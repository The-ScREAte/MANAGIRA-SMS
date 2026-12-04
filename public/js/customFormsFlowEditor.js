// The Custom editor's "After it's sent" (feature form_flows): up to five steps, each one line.
// What happens (Ask to approve, Ask to acknowledge, Just tell), who it is for, and an optional message.
// The editor (customFormsEditor.js) draws `html(section, boot, esc)` inside More and hands clicks and
// changes to `handle(...)`. The server cleans and checks the steps again (utils/formFlows.js).
(function () {
  'use strict';
  var MAX = 5;
  var ACTIONS = [['approve', 'Ask to approve'], ['acknowledge', 'Ask to acknowledge'], ['tell', 'Just tell']];
  var DAYS = [1, 2, 3, 5, 7, 14];

  function uid() { return 's_' + Math.random().toString(36).slice(2, 10).padEnd(8, 'x'); }
  function placeOk(s) { return s.filledBy === 'staff' || s.filledBy === 'parent' || s.filledBy === 'student'; }
  function stepsOf(s) { return s.flow && s.flow.steps ? s.flow.steps : []; }

  // "role:Manager", "person:12", "parents" <-> { kind, ... }
  function whoValue(who) {
    if (!who) return '';
    if (who.kind === 'person') return who.userId ? 'person:' + who.userId : '';
    if (who.kind === 'role') return who.role ? 'role:' + who.role : '';
    if (who.kind === 'school_role') return who.roleId ? 'school_role:' + who.roleId : '';
    return who.kind || '';
  }
  function whoFrom(value) {
    var p = String(value || '').split(':');
    if (p[0] === 'person') return { kind: 'person', userId: Number(p[1]) || null };
    if (p[0] === 'role') return { kind: 'role', role: p[1] };
    if (p[0] === 'school_role') return { kind: 'school_role', roleId: Number(p[1]) || null };
    if (['filler', 'student', 'parents', 'main_teacher'].indexOf(p[0]) !== -1) return { kind: p[0] };
    return { kind: 'person', userId: null };
  }

  function nameFor(who, boot) {
    var flows = boot.flows || { staff: [], roles: [] };
    if (who.kind === 'person') { var p = flows.staff.filter(function (x) { return x.id === who.userId; })[0]; return p ? { text: p.name, plural: false } : null; }
    if (who.kind === 'role') return { text: 'A ' + String(who.role || 'manager').toLowerCase(), plural: false };
    if (who.kind === 'school_role') { var r = flows.roles.filter(function (x) { return x.id === who.roleId; })[0]; return r ? { text: 'The ' + r.name, plural: false } : null; }
    if (who.kind === 'main_teacher') return { text: 'The main teacher', plural: false };
    if (who.kind === 'filler') return { text: 'The sender', plural: false };
    if (who.kind === 'student') return { text: 'The student', plural: false };
    if (who.kind === 'parents') return { text: 'The parents', plural: true };
    return null;
  }
  // "A parent fills it in → A manager approves → The parents acknowledge"
  function summary(s, boot) {
    var steps = stepsOf(s);
    if (!steps.length) return '';
    var start = s.filledBy === 'parent' ? 'A parent fills it in' : s.filledBy === 'student' ? 'The student fills it in' : 'Staff fill it in';
    var parts = [start];
    steps.forEach(function (step) {
      var who = nameFor(step.who, boot);
      if (!who) { parts.push('Someone'); return; }
      var verb = step.action === 'approve' ? (who.plural ? 'approve' : 'approves') : step.action === 'acknowledge' ? (who.plural ? 'acknowledge' : 'acknowledges') : (who.plural ? 'are told' : 'is told');
      parts.push(who.text + ' ' + verb);
    });
    return parts.join(' → ');
  }

  function whoSelect(step, index, s, boot, esc) {
    var flows = boot.flows || { staff: [], roles: [] };
    var value = whoValue(step.who);
    var protectedOnly = s.protected && step.action !== 'tell';
    function opt(v, label) { return '<option value="' + esc(v) + '"' + (v === value ? ' selected' : '') + '>' + esc(label) + '</option>'; }
    var form = [];
    if (!protectedOnly) {
      if (step.action !== 'approve') form.push(opt('filler', 'The person who filled it in'));
      form.push(opt('student', 'The student'), opt('parents', 'The student’s parents'), opt('main_teacher', 'The class’s main teacher'));
    }
    var roles = protectedOnly ? [] : [opt('role:Manager', 'A manager'), opt('role:Supervisor', 'A supervisor')].concat(flows.roles.map(function (r) { return opt('school_role:' + r.id, r.name + ' (role)'); }));
    var people = flows.staff.map(function (p) { return opt('person:' + p.id, p.name + ' · ' + p.role); });
    return '<select class="cf-input" data-fl-who="' + index + '" aria-label="Step ' + (index + 1) + ': who">'
      + '<option value=""' + (value ? '' : ' selected') + ' disabled>Choose who…</option>'
      + (form.length ? '<optgroup label="On this form">' + form.join('') + '</optgroup>' : '')
      + (roles.length ? '<optgroup label="A role">' + roles.join('') + '</optgroup>' : '')
      + (people.length ? '<optgroup label="A person">' + people.join('') + '</optgroup>' : '') + '</select>';
  }

  function stepHtml(step, index, total, s, boot, esc) {
    var n = index + 1;
    return '<li class="cf-flowstep">'
      + '<span class="cf-flowstep__n" aria-hidden="true">' + n + '</span>'
      + '<div class="cf-flowstep__body">'
      + '<div class="cf-flowstep__row">'
      + '<select class="cf-input cf-flowstep__action" data-fl-action="' + index + '" aria-label="Step ' + n + ': what happens">' + ACTIONS.map(function (a) { return '<option value="' + a[0] + '"' + (step.action === a[0] ? ' selected' : '') + '>' + a[1] + '</option>'; }).join('') + '</select>'
      + whoSelect(step, index, s, boot, esc)
      + '<input type="text" class="cf-input cf-flowstep__msg" data-fl-msg="' + index + '" maxlength="400" value="' + esc(step.message || '') + '" placeholder="Message to them (optional)" aria-label="Step ' + n + ': message" />'
      + '<div class="cf-flowstep__tools">'
      + '<label class="cf-check"><input type="checkbox" data-fl-email="' + index + '"' + (step.email !== false ? ' checked' : '') + ' /><span>Email them</span></label>'
      + '<button type="button" class="cf-flowbtn" data-fl-up="' + index + '"' + (index === 0 ? ' disabled' : '') + ' aria-label="Move step ' + n + ' up" title="Move up">↑</button>'
      + '<button type="button" class="cf-flowbtn" data-fl-down="' + index + '"' + (index === total - 1 ? ' disabled' : '') + ' aria-label="Move step ' + n + ' down" title="Move down">↓</button>'
      + '<button type="button" class="cf-flowbtn" data-fl-remove="' + index + '" aria-label="Remove step ' + n + '" title="Remove">×</button>'
      + '</div></div>'
      + '</div></li>';
  }

  var STARTERS = [
    ['approve-then-parent', 'Approval then parent acknowledges'],
    ['manager-approves', 'Manager approves'],
    ['tell-principal', 'Tell the principal']
  ];
  function starterSteps(key, boot) {
    var flows = boot.flows || { roles: [] };
    var head = flows.roles.filter(function (r) { return /principal|head/i.test(r.name); })[0];
    var principal = head ? { kind: 'school_role', roleId: head.id } : { kind: 'role', role: 'Manager' };
    if (key === 'approve-then-parent') return [{ action: 'approve', who: { kind: 'role', role: 'Manager' } }, { action: 'acknowledge', who: { kind: 'parents' } }];
    if (key === 'manager-approves') return [{ action: 'approve', who: { kind: 'role', role: 'Manager' } }];
    return [{ action: 'tell', who: principal }];
  }

  // The "After it's sent" row (inside More). Empty when the school doesn't have approvals or the form can't have steps.
  function html(s, boot, esc) {
    if (!boot.flows || !placeOk(s)) return '';
    var steps = stepsOf(s);
    var body;
    if (!steps.length) {
      body = '<p class="cf-hint">Nothing happens after it’s sent, except the people you chose under Tell.</p>'
        + '<div class="cf-flow__starters" role="group" aria-label="Start from an example">' + STARTERS.map(function (x) { return '<button type="button" class="cf-chip" data-fl-starter="' + x[0] + '">' + x[1] + '</button>'; }).join('') + '</div>'
        + '<button type="button" class="cf-btn cf-btn--sm" data-fl-add>+ Add a step</button>';
    } else {
      var days = (s.flow && s.flow.remindDays) || 3;
      body = '<ol class="cf-flowsteps">' + steps.map(function (step, i) { return stepHtml(step, i, steps.length, s, boot, esc); }).join('') + '</ol>'
        + '<p class="cf-flow__sum" aria-live="polite">' + esc(summary(s, boot)) + '</p>'
        + '<div class="cf-flow__foot"><button type="button" class="cf-btn cf-btn--sm" data-fl-add' + (steps.length >= MAX ? ' disabled' : '') + '>+ Add a step</button>'
        + '<label class="cf-flow__remind">Remind after <select class="cf-input cf-input--auto" data-fl-days aria-label="Remind after how many days">' + DAYS.map(function (d) { return '<option value="' + d + '"' + (d === days ? ' selected' : '') + '>' + d + (d === 1 ? ' day' : ' days') + '</option>'; }).join('') + '</select></label>'
        + '<button type="button" class="cf-link cf-link--danger" data-fl-clear>Remove all steps</button></div>'
        + (steps.some(function (st) { return (st.who.kind === 'parents' || st.who.kind === 'student') && !(s.showParents || s.showStudents || s.filledBy === 'parent' || s.filledBy === 'student'); }) ? '<p class="cf-hint">Parents and students see the answers when asked to approve or acknowledge.</p>' : '')
        + (s.protected ? '<p class="cf-hint">This form is protected: only people who build forms can be asked to approve or acknowledge it.</p>' : '');
    }
    return '<div class="cf-prop"><div class="cf-prop__label">After it’s sent</div><div class="cf-prop__body cf-flow">' + body + '</div></div>';
  }

  function ensure(s) { if (!s.flow) s.flow = { steps: [], remindDays: 3 }; return s.flow; }
  function setSteps(s, steps) { if (!steps.length) s.flow = null; else { ensure(s).steps = steps; } }

  // Returns 'redraw', 'quiet' (typed text: nothing to redraw) or false (not ours).
  function click(e, s) {
    var t;
    if ((t = e.target.closest('[data-fl-starter]'))) {
      var boot = window.__cfBoot || {};
      ensure(s).steps = starterSteps(t.getAttribute('data-fl-starter'), boot).map(function (x) { return { id: uid(), action: x.action, who: x.who, message: '', email: true }; });
      return 'redraw';
    }
    if (e.target.closest('[data-fl-add]')) {
      var steps = stepsOf(s).slice();
      if (steps.length >= MAX) return 'redraw';
      steps.push({ id: uid(), action: 'approve', who: { kind: 'person', userId: null }, message: '', email: true });
      setSteps(s, steps);
      return 'redraw';
    }
    if ((t = e.target.closest('[data-fl-remove]'))) { var r = stepsOf(s).slice(); r.splice(Number(t.getAttribute('data-fl-remove')), 1); setSteps(s, r); return 'redraw'; }
    if ((t = e.target.closest('[data-fl-up],[data-fl-down]'))) {
      var up = t.hasAttribute('data-fl-up');
      var i = Number(t.getAttribute(up ? 'data-fl-up' : 'data-fl-down'));
      var list = stepsOf(s).slice();
      var j = up ? i - 1 : i + 1;
      if (j < 0 || j >= list.length) return 'redraw';
      var tmp = list[i]; list[i] = list[j]; list[j] = tmp;
      setSteps(s, list);
      return 'redraw';
    }
    if (e.target.closest('[data-fl-clear]')) { s.flow = null; return 'redraw'; }
    return false;
  }
  function input(e, s) {
    var t = e.target.closest ? e.target.closest('[data-fl-msg]') : null;
    if (!t) return false;
    var step = stepsOf(s)[Number(t.getAttribute('data-fl-msg'))];
    if (step) step.message = t.value;
    return 'quiet';
  }
  function change(e, s) {
    var t = e.target;
    if (!t || !t.getAttribute) return false;
    var steps = stepsOf(s);
    if (t.hasAttribute('data-fl-action')) {
      var a = steps[Number(t.getAttribute('data-fl-action'))];
      if (a) {
        a.action = t.value;
        // The person who filled it in can't approve their own form.
        if (a.action === 'approve' && a.who && a.who.kind === 'filler') a.who = { kind: 'person', userId: null };
      }
      return 'redraw';
    }
    if (t.hasAttribute('data-fl-who')) { var w = steps[Number(t.getAttribute('data-fl-who'))]; if (w) w.who = whoFrom(t.value); return 'redraw'; }
    if (t.hasAttribute('data-fl-email')) { var m = steps[Number(t.getAttribute('data-fl-email'))]; if (m) m.email = t.checked; return 'quiet'; }
    if (t.hasAttribute('data-fl-days')) { ensure(s).remindDays = Number(t.value) || 3; return 'quiet'; }
    return false;
  }

  window.CFFlowEditor = { html: html, click: click, input: input, change: change, summary: summary, MAX: MAX };
})();
