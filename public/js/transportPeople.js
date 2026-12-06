// Transportation page: the Students list, the Requests tab and the panel that slides
// in from the right for both. Everything saves in place, without reloading the page.
(function () {
  'use strict';

  var root = document.getElementById('tm-people-data');
  if (!root || root.dataset.bound === '1') return;
  root.dataset.bound = '1';
  var data = JSON.parse(root.textContent || '{}');
  var buses = data.buses || [];
  var routes = data.routes || [];
  var stops = data.stops || [];
  var unit = data.unit === 'mi' ? 'mi' : 'km';

  var $ = function (id) { return document.getElementById(id); };
  var panel = $('tm-panel');
  var backdrop = $('tm-panel-backdrop');
  var panelBody = $('tm-panel-body');
  var panelTitle = $('tm-panel-title');
  if (!panel) return;

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function getJson(url) {
    return fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } }).then(readJson);
  }
  function postForm(url, fields) {
    var body = new URLSearchParams();
    Object.keys(fields).forEach(function (key) {
      var value = fields[key];
      if (Array.isArray(value)) value.forEach(function (item) { body.append(key, item); });
      else if (value !== null && value !== undefined) body.append(key, value);
    });
    return fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: body.toString()
    }).then(readJson);
  }
  function readJson(res) {
    return res.json().catch(function () { return null; }).then(function (json) {
      if (!res.ok || !json || json.success === false || json.ok === false) throw new Error((json && json.message) || 'Something went wrong. Please try again.');
      return json;
    });
  }
  function options(list, valueKey, label, selected, emptyLabel) {
    return '<option value="">' + esc(emptyLabel) + '</option>' + list.map(function (item) {
      var value = String(item[valueKey]);
      return '<option value="' + esc(value) + '"' + (String(selected) === value ? ' selected' : '') + '>' + esc(label(item)) + '</option>';
    }).join('');
  }
  function busOptions(selected) { return options(buses, 'bus_id', function (b) { return 'Bus ' + b.bus_number; }, selected, 'No bus yet'); }
  function routeOptions(selected) { return options(routes, 'route_id', function (r) { return r.route_name; }, selected, 'No route yet'); }
  function stopOptions(routeId, selected) {
    var list = stops.filter(function (s) { return String(s.route_id) === String(routeId); });
    return options(list, 'stop_id', function (s) { return s.stop_name; }, selected, list.length ? 'Choose a stop' : 'No stops on this route');
  }
  function bindRouteStop(form) {
    var route = form.querySelector('[name="routeId"]');
    var stop = form.querySelector('[name="stopId"]');
    if (route && stop) route.addEventListener('change', function () { stop.innerHTML = stopOptions(route.value, ''); });
  }
  function fmtDate(value) {
    try { return new Date(value).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }); } catch (_) { return ''; }
  }
  function fmtDistance(km) {
    if (km === null || km === undefined) return '';
    return unit === 'mi' ? (km * 0.621371).toFixed(1) + ' mi' : km.toFixed(1) + ' km';
  }

  /* ---------- panel ---------- */
  var openRow = null;
  function openPanel(title, row) {
    panelTitle.textContent = title;
    panelBody.innerHTML = '<p class="ux-muted">Loading…</p>';
    if (openRow) openRow.classList.remove('is-selected');
    openRow = row || null;
    if (openRow) openRow.classList.add('is-selected');
    backdrop.hidden = false;
    panel.classList.add('is-open');
    panel.setAttribute('aria-hidden', 'false');
    $('tm-panel-close').focus();
  }
  function closePanel() {
    panel.classList.remove('is-open');
    panel.setAttribute('aria-hidden', 'true');
    backdrop.hidden = true;
    if (openRow) { openRow.classList.remove('is-selected'); if (openRow.isConnected) openRow.focus(); openRow = null; }
  }
  $('tm-panel-close').addEventListener('click', closePanel);
  /* the backdrop does not close the panel */
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && panel.classList.contains('is-open')) closePanel();
  });
  function showPanelError(message) { panelBody.innerHTML = '<p class="fs-flash is-bad" role="alert">' + esc(message) + '</p>'; }
  function emptyBox(title, line) { return '<div class="fs-empty"><b>' + esc(title) + '</b>' + esc(line) + '</div>'; }
  function formMessage(form, text, isError) {
    var note = form.querySelector('[data-form-note]');
    if (!note) return;
    note.hidden = !text;
    note.textContent = text || '';
    note.classList.toggle('is-error', Boolean(isError));
  }

  /* ---------- students ---------- */
  var setStudentAccess = function () {};
  var list = $('tm-students-table');
  if (list) {
    // The page sends one small record per student; the rows of the page being shown are drawn here, 20 at a time.
    var classNames = data.classNames || {};
    var records = (data.students || []).map(function (s) {
      return { id: String(s[0]), name: String(s[1]), klass: String(s[2]), className: classNames[s[2]] || 'No class', access: s[3] === 1, lower: String(s[1]).toLowerCase() };
    });
    var byId = {};
    records.forEach(function (r) { byId[r.id] = r; });
    var body = $('tm-students-body');
    var nameFilter = $('tm-filter-name');
    var classFilter = $('tm-filter-class');
    var accessFilter = $('tm-filter-access');
    var shown = $('tm-students-shown');
    var empty = $('tm-students-empty');
    var classTools = $('tm-class-tools');
    var editClass = $('tm-class-edit');
    var saveClass = $('tm-class-save');
    var cancelClass = $('tm-class-cancel');
    var notify = $('tm-class-notify');
    var classNote = $('tm-class-note');
    var box = list.closest('.fs-tablebox');
    var bulk = false;
    var picks = {};
    var matches = records;
    var pager = null;
    var pagerHost = $('tm-students-pager');

    var rowHtml = function (r) {
      var yes = bulk ? Boolean(picks[r.id]) : r.access;
      return '<tr class="ux-row" tabindex="0" data-student-id="' + esc(r.id) + '">'
        + '<td class="tm-check-cell"><input class="tm-student-chk" type="checkbox" aria-label="Bus access for ' + esc(r.name) + '"' + (picks[r.id] ? ' checked' : '') + ' /></td>'
        + '<td><strong data-name>' + esc(r.name) + '</strong></td>'
        + '<td>' + esc(r.className) + '</td>'
        + '<td><span class="fs-pill ' + (yes ? 'is-paid' : 'is-quiet') + '">' + (yes ? 'Bus access' : 'No bus access') + '</span></td>'
        + '</tr>';
    };
    var draw = function () {
      var slice = matches;
      if (!bulk && pager) { var st = pager.state; slice = matches.slice((st.page - 1) * st.size, st.page * st.size); }
      body.innerHTML = slice.map(rowHtml).join('');
    };
    if (window.ManagiraPager && pagerHost) {
      pager = window.ManagiraPager.create({ mount: pagerHost, key: 'transport-students', total: records.length, label: 'Students', onChange: draw });
    }
    // Class and bus access stay out of sight until Filters is pressed; the number says how many are set.
    var filterToggle = $('tm-filters-toggle');
    var filterPanel = $('tm-filter-panel');
    var filterCount = $('tm-filters-count');
    $('tm-students-form').addEventListener('submit', function (event) { event.preventDefault(); });
    filterToggle.addEventListener('click', function () {
      var open = !filterPanel.classList.contains('is-open');
      filterPanel.classList.toggle('is-open', open);
      filterToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });

    var refreshRiderCount = function () {
      var el = $('tm-riders-count');
      if (el) el.textContent = records.filter(function (r) { return r.access; }).length;
    };
    var applyFilters = function () {
      var name = nameFilter.value.trim().toLowerCase();
      var klass = classFilter.value;
      var access = accessFilter.value;
      matches = records.filter(function (r) {
        if (bulk) return r.klass === klass;
        return (!name || r.lower.indexOf(name) >= 0) && (!klass || r.klass === klass) && (!access || (access === 'yes') === r.access);
      });
      var set = (klass ? 1 : 0) + (access ? 1 : 0);
      filterCount.hidden = !set;
      filterCount.textContent = String(set);
      shown.textContent = matches.length === records.length ? plural(records.length, 'student') : matches.length + ' of ' + plural(records.length, 'student');
      empty.hidden = matches.length > 0;
      if (box) box.hidden = !matches.length;
      classTools.hidden = !klass;
      if (notify) {
        notify.hidden = !klass || klass === '__unassigned__';
        notify.dataset.contextId = klass;
      }
      if (!klass && bulk) { setBulk(false); return; }
      if (pager && !bulk) pager.setTotal(matches.length); else draw();
      if (pagerHost) pagerHost.hidden = bulk || (pager ? pagerHost.hidden : false);
    };
    var plural = function (n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); };
    var setBulk = function (on) {
      bulk = on;
      list.classList.toggle('is-bulk', on);
      editClass.hidden = on;
      saveClass.hidden = !on;
      cancelClass.hidden = !on;
      classFilter.disabled = on;
      nameFilter.disabled = on;
      accessFilter.disabled = on;
      classNote.textContent = on ? 'Tick who has bus access, then save.' : '';
      picks = {};
      if (on) records.forEach(function (r) { if (r.klass === classFilter.value) picks[r.id] = r.access; });
      if (on && pagerHost) pagerHost.hidden = true;
      applyFilters();
      if (!on && pager) pager.refresh();
    };
    setStudentAccess = function (id, yes) {
      var r = byId[String(id)];
      if (!r) return;
      r.access = Boolean(yes);
      refreshRiderCount();
      draw();
    };

    [nameFilter, classFilter, accessFilter].forEach(function (el) {
      el.addEventListener('input', applyFilters);
      el.addEventListener('change', applyFilters);
    });
    $('tm-filters-clear').addEventListener('click', function () {
      nameFilter.value = ''; classFilter.value = ''; accessFilter.value = '';
      applyFilters();
    });
    editClass.addEventListener('click', function () { setBulk(true); });
    cancelClass.addEventListener('click', function () { setBulk(false); });
    body.addEventListener('change', function (event) {
      var box2 = event.target.closest('.tm-student-chk');
      var row = box2 && box2.closest('tr[data-student-id]');
      if (row) picks[row.dataset.studentId] = box2.checked;
    });
    saveClass.addEventListener('click', function () {
      var klass = classFilter.value;
      var inClass = records.filter(function (r) { return r.klass === klass; });
      var selected = inClass.filter(function (r) { return picks[r.id]; });
      saveClass.disabled = true;
      classNote.textContent = 'Saving…';
      postForm('/transportation/manage/students/access', {
        classId: klass,
        allStudentIds: inClass.map(function (r) { return r.id; }),
        selectedStudentIds: selected.map(function (r) { return r.id; })
      }).then(function () {
        inClass.forEach(function (r) { r.access = Boolean(picks[r.id]); });
        refreshRiderCount();
        setBulk(false);
        classNote.textContent = 'Saved.';
      }).catch(function (error) {
        classNote.textContent = error.message;
      }).then(function () { saveClass.disabled = false; });
    });

    var renderStudent = function (info, record) {
      var s = info.student, a = info.assignment;
      panelTitle.textContent = s.firstName + ' ' + s.lastName;
      panelBody.innerHTML = '<form class="tm-form" novalidate>'
        + '<section class="ux-sec tm-sec--first">'
        + '<div class="ux-kv"><span>Class</span><strong>' + esc(s.className || 'None') + '</strong></div>'
        + '<div class="ux-kv"><span>Home address</span><strong>' + esc(s.address || 'None') + '</strong></div>'
        + '</section>'
        + '<section class="ux-sec"><label class="tm-switch"><span>Bus access</span><input type="checkbox" name="busAccess" value="1"' + (a.active ? ' checked' : '') + (data.canRiderList ? '' : ' disabled') + ' /><i aria-hidden="true"></i></label>'
        + '<div class="tm-fields" data-bus-fields' + (a.active ? '' : ' hidden') + '>'
        + '<label class="tm-field tm-field--wide"><span>Bus</span><select name="busId">' + busOptions(a.busId) + '</select></label>'
        + '<label class="tm-field tm-field--wide"><span>Route</span><select name="routeId">' + routeOptions(a.routeId) + '</select></label>'
        + '<label class="tm-field tm-field--wide"><span>Stop</span><select name="stopId">' + stopOptions(a.routeId, a.stopId) + '</select></label>'
        + '<label class="tm-field"><span>Pick-up time</span><input type="time" name="pickupTime" value="' + esc(a.pickupTime) + '" /></label>'
        + '<label class="tm-field"><span>Drop-off time</span><input type="time" name="dropoffTime" value="' + esc(a.dropoffTime) + '" /></label>'
        + '<label class="tm-field tm-field--wide"><span>Pick-up address</span><input name="homeAddress" maxlength="300" autocomplete="off" placeholder="' + esc(s.address || 'Street, area') + '" value="' + esc(a.homeAddress) + '" /></label>'
        + '<label class="tm-check tm-field--wide"><input type="checkbox" name="addressAsStop" value="1"' + (a.addressAsStop ? ' checked' : '') + ' /> Use the address as the stop</label>'
        + '</div></section>'
        + '<p class="tm-form__note" data-form-note role="status" hidden></p>'
        + '<div class="tm-form__actions"><button type="button" class="fs-btn" data-close>Cancel</button><button type="submit" class="fs-btn is-primary">Save</button></div>'
        + '</form>';
      var form = panelBody.querySelector('form');
      bindRouteStop(form);
      // Someone with only the Rider List can't change bus, route or stop, and the other way round.
      if (!data.canStudentRoutes) {
        ['busId', 'routeId', 'stopId', 'pickupTime', 'dropoffTime', 'homeAddress', 'addressAsStop'].forEach(function (name) { form.elements[name].disabled = true; });
      }
      form.elements.busAccess.addEventListener('change', function () {
        form.querySelector('[data-bus-fields]').hidden = !form.elements.busAccess.checked;
      });
      form.querySelector('[data-close]').addEventListener('click', closePanel);
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        var fields = Object.fromEntries(new FormData(form).entries());
        var submit = form.querySelector('[type="submit"]');
        submit.disabled = true;
        formMessage(form, 'Saving…');
        postForm('/transportation/manage/students/' + encodeURIComponent(s.id) + '/save', fields).then(function (result) {
          setStudentAccess(record.id, Boolean(result.hasAccess));
          applyFilters();
          if (result.warning) formMessage(form, result.warning, true);
          else closePanel();
        }).catch(function (error) {
          formMessage(form, error.message, true);
        }).then(function () { submit.disabled = false; });
      });
    };

    var openStudent = function (row) {
      if (bulk) return;
      var record = byId[row.dataset.studentId];
      if (!record) return;
      openPanel(record.name, row);
      var wanted = row;
      getJson('/transportation/manage/students/' + encodeURIComponent(record.id)).then(function (info) {
        if (openRow === wanted) renderStudent(info, record);
      }).catch(function (error) { if (openRow === wanted) showPanelError(error.message); });
    };
    list.addEventListener('click', function (event) {
      if (event.target.closest('input, label')) return;
      var row = event.target.closest('tr.ux-row');
      if (row) openStudent(row);
    });
    list.addEventListener('keydown', function (event) {
      if ((event.key === 'Enter' || event.key === ' ') && event.target.matches('tr.ux-row')) {
        event.preventDefault();
        openStudent(event.target);
      }
    });
    applyFilters();
    if (pager) pager.refresh();
  }

  // Search boxes above the Requests and Reports lists, which redraw as they refresh.
  document.querySelectorAll('[data-search-list]').forEach(function (input) {
    var target = $(input.getAttribute('data-search-list'));
    if (!target) return;
    var apply = function () {
      var wanted = input.value.trim().toLowerCase();
      target.querySelectorAll('tr.ux-row').forEach(function (row) {
        row.hidden = Boolean(wanted) && row.textContent.toLowerCase().indexOf(wanted) < 0;
      });
    };
    input.addEventListener('input', apply);
    new MutationObserver(apply).observe(target, { childList: true });
  });

  /* ---------- what is waiting: the menu's one badge, and the tiles ---------- */
  var counts = { requests: 0, reports: 0 };
  var showNavCount = function () {
    var badge = $('tx-nav-requests');
    if (!badge) return;
    var total = counts.requests + counts.reports;
    badge.textContent = total > 99 ? '99+' : String(total);
    badge.hidden = !total;
  };

  /* ---------- driver reports ---------- */
  var reportList = $('tm-reports-list');
  if (reportList) {
    var reportBucket = 'new';
    var reportCache = {};
    var reportDrawn = null;
    var setReportCount = function (count) {
      var el = $('tm-reports-tab-count');
      if (el) { el.textContent = count; el.hidden = !count; }
      var tile = $('tm-reports-tile');
      if (tile) tile.textContent = count;
      counts.reports = Number(count) || 0;
      showNavCount();
    };
    var drawReports = function (result) {
      var key = reportBucket + JSON.stringify(reportBucket === 'arrivals' ? result.arrivals : result.reports);
      if (key === reportDrawn) return;
      reportDrawn = key;
      if (reportBucket === 'arrivals') {
        if (!result.arrivals.length) { reportList.innerHTML = emptyBox('No arrival checks yet', 'After a driver checks arrival at the end of a trip, it is listed here.'); return; }
        reportList.innerHTML = '<div class="fs-tablebox"><table class="fs-table no-global-sort"><thead><tr><th>Date</th><th>Route</th><th>Driver</th><th>Arrived</th></tr></thead><tbody>' + result.arrivals.map(function (a) {
          var all = a.arrived === a.total;
          return '<tr class="ux-row" tabindex="0" data-trip-id="' + a.tripId + '"><td>' + esc(fmtDate(a.checkedAt)) + '</td><td><strong>' + esc(a.routeName || 'Route') + '</strong></td><td>' + esc(a.driverName || '–') + '</td><td><span class="fs-pill ' + (all ? 'is-paid' : 'is-part') + '">' + a.arrived + ' of ' + a.total + '</span></td></tr>';
        }).join('') + '</tbody></table></div>';
        return;
      }
      if (!result.reports.length) { reportList.innerHTML = reportBucket === 'old' ? emptyBox('No reviewed reports yet', 'Reports you have reviewed are kept here.') : emptyBox('No new reports', 'Drivers send reports from the driver screen.'); return; }
      reportList.innerHTML = '<div class="fs-tablebox"><table class="fs-table no-global-sort"><thead><tr><th>Report</th><th>About</th><th>Driver</th><th>Date</th><th>Priority</th></tr></thead><tbody>' + result.reports.map(function (r) {
        return '<tr class="ux-row" tabindex="0" data-report-id="' + r.id + '"><td><strong>' + esc(r.issue || r.categoryLabel) + '</strong></td><td>' + esc(r.studentName || [r.busNumber ? 'Bus ' + r.busNumber : '', r.routeName].filter(Boolean).join(' · ') || '–') + '</td><td>' + esc(r.driverName || '–') + '</td><td>' + esc(fmtDate(r.createdAt)) + '</td><td><span class="fs-pill ' + (r.priority === 'urgent' ? 'is-late' : 'is-quiet') + '">' + (r.priority === 'urgent' ? 'Urgent' : 'Normal') + '</span></td></tr>';
      }).join('') + '</tbody></table></div>';
    };
    var loadReports = function () {
      var asked = reportBucket;
      if (reportCache[asked]) drawReports(reportCache[asked]);
      else { reportDrawn = null; reportList.innerHTML = '<p class="tx-note">Loading…</p>'; }
      return getJson('/transportation/manage/reports?bucket=' + asked).then(function (result) {
        reportCache[asked] = result;
        setReportCount(result.newCount);
        if (asked === reportBucket) drawReports(result);
      }).catch(function (error) {
        if (asked === reportBucket && !reportCache[asked]) reportList.innerHTML = '<p class="fs-flash is-bad" role="alert">' + esc(error.message) + '</p>';
      });
    };
    var openReportPanel = function (row) {
      var cached = reportCache[reportBucket] || {};
      if (row.dataset.tripId) {
        var trip = (cached.arrivals || []).find(function (a) { return String(a.tripId) === row.dataset.tripId; });
        if (!trip) return;
        openPanel(trip.routeName || 'Trip', row);
        panelBody.innerHTML = '<section class="ux-sec tm-sec--first">'
          + '<div class="ux-kv"><span>Date</span><strong>' + esc(fmtDate(trip.checkedAt)) + '</strong></div>'
          + '<div class="ux-kv"><span>Driver</span><strong>' + esc(trip.driverName || '–') + '</strong></div>'
          + '<div class="ux-kv"><span>Bus</span><strong>' + esc(trip.busNumber || '–') + '</strong></div>'
          + '<div class="ux-kv"><span>Arrived</span><strong>' + trip.arrived + ' of ' + trip.total + '</strong></div>'
          + (trip.parentConfirmed + trip.parentPending + trip.parentNotArrived ? '<div class="ux-kv"><span>Parents</span><strong>' + trip.parentConfirmed + ' confirmed, ' + trip.parentNotArrived + ' said no, ' + trip.parentPending + ' waiting</strong></div>' : '')
          + '</section>'
          + (trip.missing.length ? '<section class="ux-sec"><h3>Did not arrive</h3>' + trip.missing.map(function (m) { return '<div class="ux-kv"><span>' + esc(m.student) + '</span><strong>' + esc(m.reason) + (m.note ? '<br />' + esc(m.note) : '') + '</strong></div>'; }).join('') + '</section>' : '');
        return;
      }
      var report = (cached.reports || []).find(function (r) { return String(r.id) === row.dataset.reportId; });
      if (!report) return;
      openPanel(report.issue || report.categoryLabel, row);
      var who = report.studentId
        ? '<section class="ux-sec"><h3>Who else sees this</h3><label class="tm-check"><input type="checkbox" name="shareWithParents" value="1"' + (report.shareWithParents ? ' checked' : '') + ' /> Parents</label><label class="tm-check" style="margin-top:8px;"><input type="checkbox" name="shareWithTeachers" value="1"' + (report.shareWithTeachers ? ' checked' : '') + ' /> Teachers</label><p class="ux-muted" style="margin-top:6px;">Teachers of this student\'s class who have Class Bus Reports.</p></section>'
        : '';
      panelBody.innerHTML = '<form class="tm-form" novalidate><section class="ux-sec tm-sec--first">'
        + '<div class="ux-kv"><span>Type</span><strong>' + esc(report.categoryLabel) + '</strong></div>'
        + (report.issue ? '<div class="ux-kv"><span>Issue</span><strong>' + esc(report.issue) + '</strong></div>' : '')
        + '<div class="ux-kv"><span>From</span><strong>' + esc(report.driverName || '–') + '</strong></div>'
        + (report.studentName ? '<div class="ux-kv"><span>Student</span><strong>' + esc(report.studentName) + (report.className ? ', ' + esc(report.className) : '') + '</strong></div>' : '')
        + (report.busNumber ? '<div class="ux-kv"><span>Bus</span><strong>' + esc(report.busNumber) + '</strong></div>' : '')
        + (report.routeName ? '<div class="ux-kv"><span>Route</span><strong>' + esc(report.routeName) + '</strong></div>' : '')
        + '<div class="ux-kv"><span>Date</span><strong>' + esc(fmtDate(report.createdAt)) + '</strong></div>'
        + (report.details ? '<p style="margin:10px 0 0;white-space:pre-wrap;">' + esc(report.details) + '</p>' : '') + '</section>'
        + who
        + '<section class="ux-sec"><label class="tm-field"><span>Note' + (report.studentId ? ' (shown to whoever you share with)' : '') + '</span><input name="note" maxlength="300" autocomplete="off" value="' + esc(report.reviewNote || '') + '" /></label></section>'
        + '<p class="tm-form__note" data-form-note role="status" hidden></p>'
        + '<div class="tm-form__actions"><button type="button" class="fs-btn" data-close>Cancel</button><button type="submit" class="fs-btn is-primary">' + (report.status === 'new' ? 'Mark reviewed' : 'Save') + '</button></div></form>';
      var form = panelBody.querySelector('form');
      form.querySelector('[data-close]').addEventListener('click', closePanel);
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        var submit = form.querySelector('[type="submit"]');
        submit.disabled = true;
        formMessage(form, 'Saving…');
        postForm('/transportation/manage/reports/' + report.id + '/review', {
          note: form.elements.note.value,
          shareWithParents: form.elements.shareWithParents && form.elements.shareWithParents.checked ? '1' : '0',
          shareWithTeachers: form.elements.shareWithTeachers && form.elements.shareWithTeachers.checked ? '1' : '0'
        }).then(function (result) {
          reportCache = {};
          setReportCount(result.newCount);
          closePanel();
          loadReports();
        }).catch(function (error) {
          submit.disabled = false;
          formMessage(form, error.message, true);
        });
      });
    };
    reportList.addEventListener('click', function (event) {
      var row = event.target.closest('tr.ux-row');
      if (row) openReportPanel(row);
    });
    reportList.addEventListener('keydown', function (event) {
      if ((event.key === 'Enter' || event.key === ' ') && event.target.matches('tr.ux-row')) { event.preventDefault(); openReportPanel(event.target); }
    });
    document.querySelectorAll('[data-report-bucket]').forEach(function (button) {
      button.addEventListener('click', function () {
        reportBucket = button.dataset.reportBucket;
        document.querySelectorAll('[data-report-bucket]').forEach(function (other) {
          other.setAttribute('aria-pressed', String(other === button));
        });
        loadReports();
      });
    });
    // Drivers send reports all day: look again whenever the tab is shown.
    document.addEventListener('tx:tab', function (event) { if (event.detail && event.detail.tab === 'reports') loadReports(); });
    loadReports();
  }

  /* ---------- requests ---------- */
  var requestList = $('tm-requests-list');
  if (requestList) {
    var bucket = 'new';
    var cache = {};
    var STATUS = {
      pending: ['Waiting', 'is-part'], approved: ['Approved', 'is-paid'],
      declined: ['Declined', 'is-late'], cancelled: ['Cancelled', 'is-quiet']
    };
    var setCount = function (count) {
      var el = $('tm-requests-tab-count');
      if (el) { el.textContent = count; el.hidden = !count; }
      var tile = $('tm-requests-tile');
      if (tile) tile.textContent = count;
      counts.requests = Number(count) || 0;
      showNavCount();
    };
    var requestRow = function (r) {
      var place = [r.routeName, r.stopName].filter(Boolean).join(' · ') || 'No stop chosen';
      var status = STATUS[r.status] || STATUS.pending;
      return '<tr class="ux-row" tabindex="0" data-request-id="' + r.id + '">'
        + '<td><strong>' + esc(r.studentName) + '</strong></td>'
        + '<td>' + esc(r.className || '–') + '</td>'
        + '<td>' + esc(place) + '</td>'
        + '<td>' + esc(r.requesterName || (r.requesterType === 'guardian' ? 'Parent' : 'Staff')) + '</td>'
        + '<td>' + esc(fmtDate(bucket === 'old' ? (r.decidedAt || r.createdAt) : r.createdAt)) + '</td>'
        + (bucket === 'old' ? '<td><span class="fs-pill ' + status[1] + '">' + status[0] + '</span></td>' : '')
        + '</tr>';
    };
    var drawn = null;
    var renderRequests = function (requests) {
      // Same list as on screen: leave it alone, so nothing flickers under the pointer.
      var key = bucket + JSON.stringify(requests);
      if (key === drawn) return;
      drawn = key;
      if (!requests.length) {
        requestList.innerHTML = bucket === 'old' ? emptyBox('No answered requests yet', 'Requests you approve or decline are kept here.') : emptyBox('No new requests', 'Families and teachers ask for a seat from the student\'s page.');
        return;
      }
      requestList.innerHTML = '<div class="fs-tablebox"><table class="fs-table no-global-sort"><thead><tr><th>Student</th><th>Class</th><th>Route and stop</th><th>Asked by</th><th>Date</th>'
        + (bucket === 'old' ? '<th>Status</th>' : '') + '</tr></thead><tbody>' + requests.map(requestRow).join('') + '</tbody></table></div>';
    };
    var loadRequests = function (quiet) {
      if (!quiet && !cache[bucket]) { drawn = null; requestList.innerHTML = '<p class="tx-note">Loading…</p>'; }
      if (cache[bucket]) renderRequests(cache[bucket]);
      var asked = bucket;
      return getJson('/transportation/manage/requests?bucket=' + asked).then(function (result) {
        cache[asked] = result.requests;
        setCount(result.newCount);
        if (asked === bucket) renderRequests(result.requests);
      }).catch(function (error) {
        if (asked === bucket && !cache[asked]) requestList.innerHTML = '<p class="fs-flash is-bad" role="alert">' + esc(error.message) + '</p>';
      });
    };
    var renderReview = function (r) {
      var mapLink = r.latitude !== null ? 'https://www.google.com/maps/search/?api=1&query=' + r.latitude + ',' + r.longitude : null;
      var who = (r.requesterName || (r.requesterType === 'guardian' ? 'Parent' : 'Staff')) + ', ' + fmtDate(r.createdAt);
      var summary = '<section class="ux-sec tm-sec--first">'
        + '<div class="ux-kv"><span>Class</span><strong>' + esc(r.className || 'None') + '</strong></div>'
        + '<div class="ux-kv"><span>Asked by</span><strong>' + esc(who) + '</strong></div>'
        + '<div class="ux-kv"><span>Address</span><strong>' + esc(r.address || 'Pin on map') + (mapLink ? '<br /><a href="' + esc(mapLink) + '" target="_blank" rel="noopener">View on map</a>' : '') + '</strong></div>'
        + (r.distanceKm !== null ? '<div class="ux-kv"><span>Distance to stop</span><strong>' + esc(fmtDistance(r.distanceKm)) + '</strong></div>' : '')
        + '</section>';
      if (r.status !== 'pending') {
        var status = STATUS[r.status] || STATUS.pending;
        panelBody.innerHTML = summary + '<section class="ux-sec"><div class="ux-kv"><span>Status</span><strong><span class="fs-pill ' + status[1] + '">' + status[0] + '</span></strong></div>'
          + '<div class="ux-kv"><span>Route and stop</span><strong>' + esc([r.routeName, r.stopName].filter(Boolean).join(' · ') || 'None') + '</strong></div>'
          + (r.decidedBy ? '<div class="ux-kv"><span>Answered by</span><strong>' + esc(r.decidedBy) + ', ' + esc(fmtDate(r.decidedAt)) + '</strong></div>' : '')
          + (r.decisionNote ? '<div class="ux-kv"><span>Note</span><strong>' + esc(r.decisionNote) + '</strong></div>' : '')
          + '</section>';
        return;
      }
      panelBody.innerHTML = summary + '<form class="tm-form" novalidate><section class="ux-sec"><h3>Put on a bus</h3><div class="tm-fields">'
        + '<label class="tm-field tm-field--wide"><span>Route</span><select name="routeId">' + routeOptions(r.routeId) + '</select></label>'
        + '<label class="tm-field tm-field--wide"><span>Stop</span><select name="stopId">' + stopOptions(r.routeId, r.stopId) + '</select></label>'
        + '<label class="tm-field tm-field--wide"><span>Bus</span><select name="busId">' + options(buses, 'bus_id', function (b) { return 'Bus ' + b.bus_number; }, '', 'The route\'s scheduled bus') + '</select></label>'
        + '<label class="tm-field tm-field--wide"><span>Note to the family (optional)</span><input name="note" maxlength="300" autocomplete="off" /></label>'
        + '</div></section><p class="tm-form__note" data-form-note role="status" hidden></p>'
        + '<div class="tm-form__actions"><button type="button" class="fs-btn is-danger" data-decline>Decline</button><button type="submit" class="fs-btn is-primary">Approve</button></div></form>';
      var form = panelBody.querySelector('form');
      bindRouteStop(form);
      var decide = function (action, fields, button) {
        button.disabled = true;
        formMessage(form, 'Saving…');
        postForm('/transportation/manage/requests/' + r.id + '/' + action, fields).then(function (result) {
          cache = {};
          setCount(result.newCount);
          closePanel();
          loadRequests(true);
          if (action === 'approve') setStudentAccess(r.studentId, true);
        }).catch(function (error) {
          formMessage(form, error.message, true);
          cache = {};
          loadRequests(true);
        }).then(function () { button.disabled = false; });
      };
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        decide('approve', Object.fromEntries(new FormData(form).entries()), form.querySelector('[type="submit"]'));
      });
      form.querySelector('[data-decline]').addEventListener('click', function (event) {
        decide('decline', { note: form.elements.note.value }, event.currentTarget);
      });
    };
    var openRequest = function (row) {
      var request = (cache[bucket] || []).find(function (r) { return String(r.id) === row.dataset.requestId; });
      if (!request) return;
      openPanel(request.studentName, row);
      renderReview(request);
    };
    requestList.addEventListener('click', function (event) {
      var row = event.target.closest('tr.ux-row');
      if (row) openRequest(row);
    });
    requestList.addEventListener('keydown', function (event) {
      if ((event.key === 'Enter' || event.key === ' ') && event.target.matches('tr.ux-row')) {
        event.preventDefault();
        openRequest(event.target);
      }
    });
    document.querySelectorAll('[data-request-bucket]').forEach(function (button) {
      button.addEventListener('click', function () {
        bucket = button.dataset.requestBucket;
        document.querySelectorAll('[data-request-bucket]').forEach(function (other) {
          other.setAttribute('aria-pressed', String(other === button));
        });
        loadRequests();
      });
    });
    // New requests come from parents and teachers: look again whenever the tab opens.
    document.addEventListener('tx:tab', function (event) { if (event.detail && event.detail.tab === 'requests') loadRequests(true); });
    loadRequests();
  }
})();
