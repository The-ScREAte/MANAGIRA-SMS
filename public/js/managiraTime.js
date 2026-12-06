/* School time for browser code (window.ManagiraTime). Mirrors utils/schoolTime.js: everyone in a
   school sees that school's day and clock, never the phone's or the server's. The school's zone
   comes from <meta name="school-tz" content="Africa/Accra"> (views/partials/head.ejs, from the
   signed-in school). Without it (signed-out pages) the browser's zone is used, then UTC.
   Nothing here throws: a bad zone or a bad date gives the safe answer. */
(function (root) {
  'use strict';
  if (root.ManagiraTime) return;

  var DAY = /^\d{4}-\d{2}-\d{2}$/;
  var WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  var NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  function okZone(z) {
    if (typeof z !== 'string' || !z || z.length > 64) return false;
    try { new Intl.DateTimeFormat('en-US', { timeZone: z }); return true; } catch (e) { return false; }
  }
  function browserZone() {
    try { var z = Intl.DateTimeFormat().resolvedOptions().timeZone; return okZone(z) ? z : 'UTC'; } catch (e) { return 'UTC'; }
  }
  function metaZone() {
    try {
      var m = root.document && root.document.querySelector && root.document.querySelector('meta[name="school-tz"]');
      var z = m && m.getAttribute('content');
      return okZone(z) ? z : '';
    } catch (e) { return ''; }
  }
  // Read on every call: the meta is cheap to read, and a page the router swaps in keeps its school.
  function zone() { return metaZone() || browserZone(); }

  var fmts = {};
  function partsFormatter(z) {
    var f = fmts[z];
    if (!f) {
      f = new Intl.DateTimeFormat('en-US', { timeZone: z, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' });
      var keys = Object.keys(fmts);
      if (keys.length > 100) fmts = {};
      fmts[z] = f;
    }
    return f;
  }

  function asDate(v) {
    if (v === undefined) return new Date();
    var d = v instanceof Date ? v : new Date(v);
    return isNaN(d.getTime()) ? null : d;
  }
  function p2(n) { return (n < 10 ? '0' : '') + n; }

  // { year, month, day, hour, minute, second, weekday (0 = Sunday), dateKey, timeKey, minutesOfDay, zone }
  function parts(at, z) {
    var zn = okZone(z) ? z : zone();
    var d = asDate(at) || new Date();
    var list;
    try { list = partsFormatter(zn).formatToParts(d); } catch (e) { zn = 'UTC'; list = partsFormatter('UTC').formatToParts(d); }
    var get = function (t) { for (var i = 0; i < list.length; i++) if (list[i].type === t) return list[i].value; return ''; };
    var hour = Number(get('hour')) % 24;
    var o = { zone: zn, year: Number(get('year')), month: Number(get('month')), day: Number(get('day')), hour: hour, minute: Number(get('minute')), second: Number(get('second')), weekday: WEEKDAYS[get('weekday')] || 0 };
    o.dateKey = o.year + '-' + p2(o.month) + '-' + p2(o.day);
    o.timeKey = p2(hour) + ':' + p2(o.minute);
    o.minutesOfDay = hour * 60 + o.minute;
    return o;
  }

  function todayKey(at) { return parts(at).dateKey; }

  // The school's day of a moment; a 'YYYY-MM-DD' string already is a day and is returned as it is.
  function dayKey(value) {
    if (typeof value === 'string' && DAY.test(value)) return value;
    var d = asDate(value);
    return d ? parts(d).dateKey : '';
  }

  function utcOf(key) { var m = DAY.test(key) ? key.split('-') : null; return m ? Date.UTC(+m[0], +m[1] - 1, +m[2]) : NaN; }
  // Calendar arithmetic only: no zone and no summer time involved.
  function addDays(key, n) {
    var t = utcOf(key);
    if (isNaN(t)) return null;
    return new Date(t + Math.round(Number(n) || 0) * 86400000).toISOString().slice(0, 10);
  }
  function weekdayOf(key) { var t = utcOf(key); return isNaN(t) ? null : new Date(t).getUTCDay(); }
  function weekdayName(key) { var w = weekdayOf(key); return w === null ? '' : NAMES[w]; }
  // Monday of the school week holding a day key.
  function mondayOf(key) { var w = weekdayOf(key); return w === null ? null : addDays(key, -((w + 6) % 7)); }

  function offsetMinutes(z, at) {
    var p = parts(at, z);
    var asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    return Math.round((asUtc - Math.floor(asDate(at).getTime() / 1000) * 1000) / 60000);
  }
  // The moment a day starts in the school's zone.
  function startOfDay(key) {
    var z = zone();
    var k = DAY.test(String(key || '')) ? key : todayKey();
    var wall = utcOf(k);
    var guess = wall - offsetMinutes(z, new Date(wall)) * 60000;
    guess = wall - offsetMinutes(z, new Date(guess)) * 60000;
    return new Date(guess);
  }

  // The school's wall clock as a LOCAL Date (what FullCalendar's `now` and old code written around
  // `new Date()` and getDate()/getHours() expect): the same year, month, day and time of day as the school.
  function wall(at) { var p = parts(at); return new Date(p.year, p.month - 1, p.day, p.hour, p.minute, p.second); }
  // Local midnight of the school's today.
  function todayDate() { var p = parts(); return new Date(p.year, p.month - 1, p.day); }

  function isToday(value) { var k = dayKey(value); return !!k && k === todayKey(); }

  // ----- writing it down -----------------------------------------------------------------
  function prefFormat() {
    try { var f = root.displayPreferences && root.displayPreferences.dateDisplayFormat; return /^(dd_mm_yyyy|mm_dd_yyyy|yyyy_mm_dd)$/.test(f) ? f : ''; } catch (e) { return ''; }
  }
  function numeric(p, format) {
    if (format === 'mm_dd_yyyy') return p2(p.month) + '/' + p2(p.day) + '/' + p.year;
    if (format === 'yyyy_mm_dd') return p.year + '/' + p2(p.month) + '/' + p2(p.day);
    return p2(p.day) + '/' + p2(p.month) + '/' + p.year;
  }
  function hasKeys(o) { for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) return true; return false; }
  function copy(o) { var r = {}; for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) r[k] = o[k]; return r; }

  // A moment (or a 'YYYY-MM-DD' calendar day, never moved by a zone) as people in the school read it.
  // opts: { format: 'dd_mm_yyyy' | 'mm_dd_yyyy' | 'yyyy_mm_dd' } or Intl options (+ locale).
  function formatDate(value, opts) {
    try {
      var o = copy(opts || {});
      var locale = o.locale || undefined; delete o.locale;
      var format = o.format; delete o.format;
      var isDay = typeof value === 'string' && DAY.test(value);
      var d = isDay ? new Date(value + 'T12:00:00Z') : asDate(value);
      if (!d) return '';
      var z = isDay ? 'UTC' : zone();
      if (format === undefined && !hasKeys(o)) format = prefFormat();
      if (format) {
        var p = isDay ? { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() } : parts(d);
        return numeric(p, format);
      }
      var style = hasKeys(o) ? o : { year: 'numeric', month: 'short', day: 'numeric' };
      style.timeZone = z;
      return new Intl.DateTimeFormat(locale, style).format(d);
    } catch (e) { return ''; }
  }
  function formatTime(value, opts) {
    try {
      var d = asDate(value);
      if (!d) return '';
      var o = copy(opts || {});
      var locale = o.locale || undefined; delete o.locale;
      var style = hasKeys(o) ? o : { hour: 'numeric', minute: '2-digit' };
      style.timeZone = zone();
      return new Intl.DateTimeFormat(locale, style).format(d);
    } catch (e) { return ''; }
  }
  function formatDateTime(value, opts) {
    try {
      var d = asDate(value);
      if (!d) return '';
      var o = copy(opts || {});
      var locale = o.locale || undefined; delete o.locale;
      var format = o.format; delete o.format;
      if (format) return (numeric(parts(d), format) + ' ' + formatTime(d, hasKeys(o) ? o : undefined)).replace(/\s+$/, '');
      var style = hasKeys(o) ? o : { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
      style.timeZone = zone();
      return new Intl.DateTimeFormat(locale, style).format(d);
    } catch (e) { return ''; }
  }

  // 'Today', 'Yesterday', 'Tomorrow', a weekday within the last 6 days, else the date. From school-zone day keys.
  function relative(value) {
    try {
      var k = dayKey(value);
      if (!k) return '';
      var t = todayKey();
      if (k === t) return 'Today';
      if (k === addDays(t, -1)) return 'Yesterday';
      if (k === addDays(t, 1)) return 'Tomorrow';
      var gap = Math.round((utcOf(t) - utcOf(k)) / 86400000);
      if (gap > 1 && gap < 7) return weekdayName(k);
      return formatDate(k);
    } catch (e) { return ''; }
  }

  root.ManagiraTime = {
    zone: zone, wall: wall, todayDate: todayDate, todayKey: todayKey, dayKey: dayKey, parts: parts, addDays: addDays, isToday: isToday,
    startOfDay: startOfDay, formatDate: formatDate, formatTime: formatTime, formatDateTime: formatDateTime,
    relative: relative, weekdayOf: weekdayOf, weekdayName: weekdayName, mondayOf: mondayOf, offsetMinutes: function (at) { return offsetMinutes(zone(), at === undefined ? new Date() : at); }
  };
})(typeof window !== 'undefined' ? window : this);
