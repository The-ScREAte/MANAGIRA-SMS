// The map beside the class Transportation tab's list (feature class_transport_tabs). One small map per tab, made the
// first time the tab is shown: the app's own basemap (ManagiraMaps.addTiles, the same as every bus map), the school,
// and either the stops of the routes this class rides (School bus) or the carpools' meeting points (Carpool).
// Live positions come from the endpoints the other maps already read. Names go in as text (tooltips are built
// with textContent). Used by public/js/classTransport.js.
(function () {
  'use strict';
  var DEFAULT_CENTER = [40.767304, -111.939857];
  var BUS_EVERY_MS = 5000;
  var CAR_EVERY_MS = 8000;
  var CAR_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 17H3v-5l2-5h11l3 5h2v5h-2"/><circle cx="7.5" cy="17" r="2"/><circle cx="16.5" cy="17" r="2"/><path d="M3 12h16"/></svg>';

  function loadLeaflet() {
    if (!document.getElementById('leaflet-css-class-dashboard')) {
      var link = document.createElement('link');
      link.id = 'leaflet-css-class-dashboard';
      link.rel = 'stylesheet';
      link.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
      document.head.appendChild(link);
    }
    if (window.L) return Promise.resolve(window.L);
    if (window.__classDashboardLeafletPromise) return window.__classDashboardLeafletPromise;
    window.__classDashboardLeafletPromise = new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
      script.onload = function () { resolve(window.L); };
      script.onerror = reject;
      document.body.appendChild(script);
    });
    return window.__classDashboardLeafletPromise;
  }
  function coord(value, max) {
    var n = Number(value);
    return value !== null && value !== '' && value !== undefined && isFinite(n) && Math.abs(n) <= max ? n : null;
  }
  function text(parts) {
    var box = document.createElement('div');
    parts.filter(Boolean).forEach(function (part, i) {
      var line = document.createElement(i === 0 ? 'strong' : 'div');
      line.textContent = part;
      box.appendChild(line);
    });
    return box;
  }

  function create(box, options) {
    options = options || {};
    var st = { L: null, map: null, layers: null, ring: null, markers: {}, lines: {}, data: null, token: 0, moved: false, fitting: false, bounds: [], timer: 0, started: false };
    var nomap = box.parentNode && box.parentNode.querySelector('[data-ct-nomap]');

    function fit() {
      if (!st.map || !box.offsetWidth || st.moved) return;
      st.fitting = true;
      st.map.invalidateSize();
      if (st.bounds.length > 1) st.map.fitBounds(st.L.latLngBounds(st.bounds).pad(0.15), { animate: false, maxZoom: 16 });
      else if (st.bounds.length === 1) st.map.setView(st.bounds[0], 14, { animate: false });
      else st.map.setView(DEFAULT_CENTER, 11, { animate: false });
      setTimeout(function () { st.fitting = false; }, 300);
    }

    function ensure() {
      if (st.started) return;
      st.started = true;
      loadLeaflet().then(function (L) {
        st.L = L;
        st.map = L.map(box, { scrollWheelZoom: false, zoomControl: true }).setView(DEFAULT_CENTER, 11);
        if (window.ManagiraMaps) window.ManagiraMaps.addTiles(st.map);
        st.layers = L.layerGroup().addTo(st.map);
        // Only the person moving the map stops it re-fitting (the basemap's own zoom events don't count).
        st.map.on('dragstart dblclick', function () { st.moved = true; });
        box.addEventListener('pointerdown', function (event) { if (event.target.closest && event.target.closest('.leaflet-control-zoom')) st.moved = true; });
        if (window.ResizeObserver) {
          var width = box.offsetWidth;
          new ResizeObserver(function () { if (box.offsetWidth && box.offsetWidth !== width) { width = box.offsetWidth; st.map.invalidateSize(); fit(); } }).observe(box);
        }
        if (st.data) draw();
      }).catch(function () {
        box.textContent = '';
        if (nomap) { nomap.hidden = false; nomap.textContent = 'Map unavailable'; }
      });
    }

    function pin(key, latlng, icon, tip, z) {
      var marker = st.L.marker(latlng, { icon: icon, zIndexOffset: z || 200, keyboard: false });
      marker.bindTooltip(tip, { direction: 'top', offset: [0, -10] });
      marker.on('click', function () { if (options.onPick) options.onPick(key); });
      marker.addTo(st.layers);
      st.markers[key] = { marker: marker, latlng: latlng };
    }

    function draw() {
      if (!st.map || !st.data) return;
      var L = st.L;
      var mine = ++st.token;
      st.layers.clearLayers();
      st.markers = {};
      st.lines = {};
      st.ring = null;
      st.bounds = [];
      var data = st.data.data;
      var school = data.school || {};
      var sLat = coord(school.lat, 90);
      var sLng = coord(school.lng, 180);
      var hasSchool = sLat !== null && sLng !== null;
      if (hasSchool) {
        L.marker([sLat, sLng], { icon: window.ManagiraMaps.schoolIcon(), zIndexOffset: 400, keyboard: false }).bindTooltip(text(['School', school.address]), { direction: 'top', offset: [0, -14] }).addTo(st.layers);
        st.bounds.push([sLat, sLng]);
      }
      var drawn = 0;
      if (st.data.kind === 'bus') {
        (data.routes || []).forEach(function (route) {
          var color = window.ManagiraMaps.routeColor(route.id);
          var stops = (route.stops || []).filter(function (s) { return coord(s.lat, 90) !== null && coord(s.lng, 180) !== null; });
          var latlngs = stops.map(function (s) { return [Number(s.lat), Number(s.lng)]; });
          stops.forEach(function (s) {
            var at = [Number(s.lat), Number(s.lng)];
            st.bounds.push(at);
            drawn += 1;
            var tip = text([s.name || 'Stop', s.riders ? s.riders + (s.riders === 1 ? ' student' : ' students') : '']);
            if (s.riders) pin('stop:' + s.id, at, window.ManagiraMaps.stopPin(color, {}), tip, 250);
            else {
              var dot = L.circleMarker(at, { radius: 5, color: color, weight: 2, fillColor: '#fff', fillOpacity: 1 });
              dot.bindTooltip(tip, { direction: 'top' });
              dot.on('click', function () { if (options.onPick) options.onPick('stop:' + s.id); });
              dot.addTo(st.layers);
              st.markers['stop:' + s.id] = { marker: dot, latlng: at };
            }
          });
          if (latlngs.length) {
            var through = (hasSchool ? [[sLat, sLng]] : []).concat(latlngs).concat(hasSchool ? [[sLat, sLng]] : []);
            var group = L.layerGroup().addTo(st.layers);
            window.ManagiraMaps.roadRoute(through).then(function (road) {
              if (mine !== st.token) return;
              var line = road && road.coordinates && road.coordinates.length > 1 ? road.coordinates : through;
              window.ManagiraMaps.drawRoute(group, line, { color: color, weight: 5, dashArray: road ? null : '6,8' });
              line.forEach(function (p) { st.bounds.push(p); });
              st.lines['route:' + route.id] = line;
              fit();
            });
          }
        });
        startLive();
      } else {
        (data.pins || []).forEach(function (p) {
          var lat = coord(p.lat, 90);
          var lng = coord(p.lng, 180);
          if (lat === null || lng === null) return;
          drawn += 1;
          st.bounds.push([lat, lng]);
          var icon = L.divIcon({ className: 'mgm-icon', html: '<div class="ct-pin">' + CAR_SVG + '</div>', iconSize: [30, 30], iconAnchor: [15, 15], tooltipAnchor: [0, -14] });
          pin('pin:' + p.id, [lat, lng], icon, text([p.carpool || 'Carpool', [p.label, p.area].filter(Boolean).join(' · '), p.students ? p.students + (p.students === 1 ? ' student' : ' students') : '']), 250);
        });
        startLive();
      }
      if (nomap) { nomap.hidden = drawn > 0; if (!drawn) nomap.textContent = data.canPins === false ? 'Pick-up points are private' : 'No map data yet'; }
      st.moved = false;
      fit();
    }

    // ---- live positions: the endpoints the other maps already read ----
    var buses = {};
    var cars = {};
    function visible() { return !document.hidden && box.offsetWidth > 0 && document.body.contains(box); }
    function startLive() {
      clearInterval(st.timer);
      if (!st.data) return;
      var bus = st.data.kind === 'bus';
      if (!bus && !(st.data.data.runs || []).length) return;
      var tick = bus ? busTick : carTick;
      st.timer = setInterval(function () { if (!document.body.contains(box)) { clearInterval(st.timer); return; } if (visible()) tick(); }, bus ? BUS_EVERY_MS : CAR_EVERY_MS);
      setTimeout(function () { if (visible()) tick(); }, 300);
    }
    function put(store, key, live, icon, label) {
      var at = [Number(live.lat), Number(live.lng)];
      var marker = store[key];
      if (!marker) { marker = st.L.marker(at, { icon: icon, zIndexOffset: 1000, keyboard: false }).bindTooltip(label, { direction: 'top', offset: [0, -16] }).addTo(st.layers); store[key] = marker; }
      else { marker.setLatLng(at); marker.setIcon(icon); }
    }
    function busTick() {
      fetch('/transportation/live/routes', { credentials: 'same-origin', headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' } })
        .then(function (res) { return res.json(); })
        .then(function (payload) {
          if (!st.data || st.data.kind !== 'bus' || !payload || !payload.success) return;
          (st.data.data.routes || []).forEach(function (route) {
            var live = payload.data && payload.data[route.id];
            var gone = !live || live.latitude === null || live.latitude === undefined || window.ManagiraMaps.isOffline(live.recorded_at);
            if (gone) { if (buses[route.id]) { st.layers.removeLayer(buses[route.id]); delete buses[route.id]; } return; }
            var stale = live.estimated || (live.recorded_at && Date.now() - new Date(live.recorded_at).getTime() > 120000);
            put(buses, route.id, { lat: live.latitude, lng: live.longitude }, window.ManagiraMaps.busIcon({ heading: live.heading_deg, label: live.bus_number || 'Bus', photo: live.driver_photo_url, stale: stale }), text(['Bus ' + (live.bus_number || ''), route.name]));
          });
        }).catch(function () { /* the next look tries again */ });
    }
    function carTick() {
      (st.data.data.runs || []).slice(0, 6).forEach(function (run) {
        fetch('/carpool/admin/live/' + encodeURIComponent(run.runId) + '.json', { credentials: 'same-origin', headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' } })
          .then(function (res) { return res.json(); })
          .then(function (payload) {
            var data = payload && (payload.data || payload);
            var position = data && data.position;
            if (!position || position.stale) { if (cars[run.runId]) { st.layers.removeLayer(cars[run.runId]); delete cars[run.runId]; } return; }
            put(cars, run.runId, { lat: position.latitude, lng: position.longitude }, st.L.divIcon({ className: 'mgm-icon', html: '<div class="ct-pin ct-pin--live">' + CAR_SVG + '</div>', iconSize: [34, 34], iconAnchor: [17, 17] }), text([run.name, 'On the way']));
          }).catch(function () { /* the next look tries again */ });
      });
    }

    return {
      // Called when the tab is shown: makes the map the first time, and sizes it again after being hidden.
      show: function () {
        ensure();
        if (st.map) setTimeout(function () { st.map.invalidateSize(); fit(); }, 60);
      },
      set: function (kind, data) { st.data = { kind: kind, data: data }; if (st.map) draw(); else ensure(); },
      // Light one place (or several) and bring it into view.
      focus: function (keys) {
        if (!st.map) return;
        keys = (Array.isArray(keys) ? keys : [keys]).filter(Boolean);
        var found = keys.map(function (k) { return st.markers[k]; }).filter(Boolean);
        if (st.ring) { st.layers.removeLayer(st.ring); st.ring = null; }
        if (!found.length) {
          var route = keys.map(function (k) { return st.lines[k]; }).filter(Boolean)[0];
          if (route) st.map.fitBounds(st.L.latLngBounds(route).pad(0.15));
          return;
        }
        var points = found.map(function (f) { return f.latlng; });
        st.ring = st.L.circleMarker(points[0], { radius: 20, color: '#ea4335', weight: 3, fillColor: '#ea4335', fillOpacity: 0.12, interactive: false }).addTo(st.layers);
        if (points.length > 1) st.map.fitBounds(st.L.latLngBounds(points).pad(0.4), { maxZoom: 16 });
        else st.map.setView(points[0], Math.max(st.map.getZoom(), 14));
        found[0].marker.openTooltip();
      },
      clearFocus: function () { if (st.ring && st.layers) { st.layers.removeLayer(st.ring); st.ring = null; } }
    };
  }

  window.ClassTransportMap = { create: create };
})();
