// The one "Due" marker (feature due_markers): a small flag and "Due 3:00 PM", the same on the Agenda pages and on the staff, parent and
// student calendars. An item with a deadline carries `due` (utils/deadlines.js):
//   { label: 'Due' | 'Closes' | 'Bill due', at: ISO instant }          a moment (a test closing, a discussion's "counts until")
//   { label: 'Due' | 'Bill due', day: 'YYYY-MM-DD', time: 'HH:MM' | '' } a day, and a time when the person gave one
// Instants and days are the SCHOOL's time (public/js/managiraTime.js; the browser's own zone only where that is missing); a day with no time is due by the end of that day.
// Quiet by default: the marker turns red-amber only when it is overdue or due today.
(function () {
  'use strict';

  var FLAG = '<path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/>';
  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function key(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function parse(k) { var p = String(k).split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  var MT = window.ManagiraTime || null;
  function clock(date) { return MT ? MT.formatTime(date, { hour: 'numeric', minute: '2-digit' }) : date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); }
  // The school's day of a moment.
  function dayKeyOf(date) { return MT ? (MT.dayKey(date) || key(date)) : key(date); }

  function has(it) { return Boolean(it && it.due && (it.due.at || it.due.day)); }
  // The moment the deadline falls, in the school's time (a day with no time: the end of that day).
  function moment(it) {
    var d = it.due;
    if (d.at) return new Date(d.at);
    if (MT && /^\d{4}-\d{2}-\d{2}$/.test(String(d.day))) {
      var start = MT.startOfDay(d.day).getTime();
      if (d.time) { var q = d.time.split(':'); return new Date(start + (+q[0] * 60 + +q[1]) * 60000); }
      return new Date(MT.startOfDay(MT.addDays(d.day, 1)).getTime() - 1000);
    }
    var day = parse(d.day);
    if (d.time) { var p = d.time.split(':'); day.setHours(+p[0], +p[1], 0, 0); return day; }
    day.setHours(23, 59, 59, 0);
    return day;
  }
  // The day it falls on, in the school's time.
  function dayOf(it) { return it.due.at ? dayKeyOf(new Date(it.due.at)) : it.due.day; }
  // "3:00 PM", or '' for a day with no time.
  function timeText(it) {
    if (it.due.at) return clock(new Date(it.due.at));
    if (!it.due.time) return '';
    var p = it.due.time.split(':');
    var d = new Date(2000, 0, 1, +p[0], +p[1]);
    return clock(d);
  }
  // What a person still has to do (a test or a discussion that has closed can't be done any more, so it is never "overdue").
  function doable(it) {
    // `watch`: staff reading a deadline that is someone else's to meet (a form families fill in); `source`: an item on the staff calendar.
    if (it.watch || it.source) return false;
    return it.layer !== 'assessment' && it.layer !== 'discussion' && it.due.label !== 'Closes';
  }
  // 'overdue' | 'today' | 'later' | 'done'. A ticked to-do is 'done'.
  function state(it, now) {
    var n = now || new Date();
    if (it.done) return 'done';
    var when = moment(it);
    if (when < n) return doable(it) ? 'overdue' : 'past';
    return dayOf(it) === dayKeyOf(n) ? 'today' : 'later';
  }
  // Days from today to the deadline's day (negative: past).
  function daysAway(it, now) {
    var n = now || new Date();
    return Math.round((parse(dayOf(it)) - parse(dayKeyOf(n))) / 86400000);
  }
  // 'Due 3:00 PM', 'Due', 'Closes 5:00 PM', 'Bill due'; overdue: 'Overdue'; a test or discussion already closed: 'Closed'.
  // `extra` adds a short tail ('Tue') for an overdue item shown on today's card.
  function text(it, now, extra) {
    var s = state(it, now);
    var t = timeText(it);
    var label = it.due.label || 'Due';
    if (s === 'overdue') return 'Overdue' + (extra ? ' · ' + extra : '');
    if (s === 'past') return 'Closed' + (extra ? ' · ' + extra : '');
    return label + (t ? ' ' + t : '');
  }
  function flag(size) {
    var s = size || 13;
    return '<svg width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + FLAG + '</svg>';
  }
  // The flag as an element (so a page never needs innerHTML for it).
  function flagNode(size) {
    var span = document.createElement('span');
    span.className = 'due__flag';
    span.innerHTML = flag(size);
    return span;
  }
  // The marker element: a flag and the text, e.g. <span class="due due--today">⚑ Due 3:00 PM</span>.
  function marker(it, opts) {
    var o = opts || {};
    var s = state(it, o.now);
    var el = document.createElement('span');
    el.className = 'due due--' + (s === 'past' ? 'later' : s);
    el.appendChild(flagNode(o.size || 13));
    el.appendChild(document.createTextNode(text(it, o.now, o.extra)));
    return el;
  }
  // Sort key inside a day: deadlines first, by time (a day with no time is the end of the day).
  function order(it) { return has(it) ? moment(it).getTime() : Infinity; }

  window.ManagiraDue = { has: has, moment: moment, dayOf: dayOf, timeText: timeText, state: state, text: text, marker: marker, flag: flag, flagNode: flagNode, order: order, daysAway: daysAway, doable: doable };
})();
