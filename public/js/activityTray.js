// The activity tray: one small panel at the bottom left of every signed-in page that shows uploads,
// downloads and background jobs (a report-card send) while people carry on with their work. It lives on the
// page itself (not in the part the page-switcher swaps), so moving between pages never stops or hides it.
//
//   ManagiraTray.add({ kind, title, detail, progress, cancel, sticky })  -> handle
//       handle.update({ title, detail, progress })   progress 0..1, or null for "working"
//       handle.done(detail, { lines, sticky })       handle.fail(message, { lines })     handle.remove()
//   ManagiraTray.watch({ kind: 'report-send', title, url })   a server job asked about until it ends; it is
//                                                             remembered for the tab, so a reload carries on
//
// Uploads (a request that carries a file) and file downloads (an answer with Content-Disposition: attachment)
// are picked up on their own. A call that has its own progress sends the header `X-Managira-Tray: off`.
// An upload shows only if it takes longer than a second or goes wrong, so quick ones never flash.
// Inside a workspace frame the tray is the top window's (same origin), so a drawer's upload shows there too.
// Everything people typed or any server text goes in with textContent only.
(function () {
  'use strict';
  if (window.__mgTrayInit) return;
  window.__mgTrayInit = true;

  var rawFetch = window.fetch ? window.fetch.bind(window) : null;
  var OPEN_KEY = 'mg:tray:open';
  var JOBS_KEY = 'mg:tray:jobs';
  var SHOW_AFTER_MS = 250;
  var DONE_LINGER_MS = 12000;

  function store(method, key, value) {
    try {
      if (method === 'get') return sessionStorage.getItem(key);
      if (method === 'set') sessionStorage.setItem(key, value);
    } catch (e) { /* private window: the tray still works */ }
    return null;
  }

  var ICONS = {
    file: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>',
    job: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4z"/></svg>',
    check: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg>',
    alert: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v5"/><path d="M12 16.5v.01"/></svg>',
    chevron: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg>',
    x: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>'
  };

  var CSS = [
    '.mg-tray{position:fixed;inset:auto auto 16px 16px;margin:0;padding:0;z-index:2147483001;width:min(340px,calc(100vw - 32px));font:400 13px/1.4 Inter,system-ui,-apple-system,"Segoe UI",sans-serif;color:#1f2937;background:#fff;border:1px solid rgba(15,23,42,.12);border-radius:12px;box-shadow:0 10px 30px rgba(15,23,42,.18);overflow:hidden}',
    '.mg-tray[hidden],.mg-tray [hidden]{display:none!important}',
    '.mg-tray button{width:auto;min-width:0;min-height:0;margin:0;box-shadow:none;text-transform:none;letter-spacing:normal}',
    '.mg-tray .mg-tray__head{width:100%;border-radius:0}',
    '.mg-tray__head{display:flex;align-items:center;width:100%;gap:8px;padding:11px 14px;border:0;background:color-mix(in srgb,var(--org-primary-color,#0d9488) 10%,#fff);color:#0f172a;font:600 14px/1.3 inherit;text-align:left;cursor:pointer}',
    '.mg-tray__head:focus-visible,.mg-tray__x:focus-visible,.mg-tray__clear:focus-visible{outline:2px solid var(--org-primary-color,#0d9488);outline-offset:-2px}',
    '.mg-tray__title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.mg-tray.has-error .mg-tray__title{color:#b42318}',
    '.mg-tray__chev{display:inline-flex;transition:transform .15s ease}',
    '.mg-tray.is-min .mg-tray__chev{transform:rotate(180deg)}',
    '.mg-tray__mini{height:3px;background:rgba(15,23,42,.08);display:none}',
    '.mg-tray.is-min .mg-tray__mini.is-on{display:block}',
    '.mg-tray__mini>i{display:block;height:100%;background:var(--org-primary-color,#0d9488);transition:width .2s ease}',
    '.mg-tray__body{max-height:min(46vh,320px);overflow:auto}',
    '.mg-tray.is-min .mg-tray__body{display:none}',
    '.mg-tray__bar{display:flex;justify-content:flex-end;padding:6px 14px 0}',
    '.mg-tray .mg-tray__clear{flex:none;border:0;background:none;color:#475569;font:500 12px/1.2 inherit;cursor:pointer;padding:4px 0}',
    '.mg-tray__clear:hover{color:#0f172a;text-decoration:underline}',
    '.mg-tray__list{list-style:none;margin:0;padding:4px 14px 12px}',
    '.mg-tray__row{padding:8px 0;border-top:1px solid rgba(15,23,42,.07)}',
    '.mg-tray__row:first-child{border-top:0}',
    '.mg-tray__line{display:flex;align-items:center;gap:8px}',
    '.mg-tray__ico{display:inline-flex;color:#64748b;flex:none}',
    '.mg-tray__row.is-done .mg-tray__ico{color:#15803d}',
    '.mg-tray__row.is-error .mg-tray__ico{color:#b42318}',
    '.mg-tray__name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}',
    '.mg-tray__x{flex:none;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border:0;border-radius:6px;background:none;color:#64748b;cursor:pointer;padding:0}',
    '.mg-tray__x:hover{background:rgba(15,23,42,.07);color:#0f172a}',
    '.mg-tray__detail{margin:2px 0 0 24px;color:#64748b;font-size:12px;overflow-wrap:anywhere}',
    '.mg-tray__row.is-done .mg-tray__detail{color:#15803d}',
    '.mg-tray__row.is-error .mg-tray__detail{color:#b42318}',
    '.mg-tray__lines{list-style:none;margin:4px 0 0 24px;padding:0;font-size:12px;color:#475569}',
    '.mg-tray__lines li{margin:2px 0;overflow-wrap:anywhere}',
    '.mg-tray__lines li.is-fail{color:#b42318}',
    '.mg-tray__lines li.is-ok{color:#15803d}',
    '.mg-tray__track{height:4px;margin:6px 0 0 24px;border-radius:2px;background:rgba(15,23,42,.1);overflow:hidden}',
    '.mg-tray__row.is-done .mg-tray__track,.mg-tray__row.is-error .mg-tray__track{display:none}',
    '.mg-tray__fill{display:block;height:100%;width:0;border-radius:2px;background:var(--org-primary-color,#0d9488);transition:width .2s ease}',
    '.mg-tray__fill.is-busy{width:38%;animation:mgTrayBusy 1.4s ease-in-out infinite}',
    '@keyframes mgTrayBusy{0%{margin-left:-38%}100%{margin-left:100%}}',
    '@media (prefers-reduced-motion:reduce){.mg-tray__fill.is-busy{animation:none;margin-left:31%}.mg-tray__fill,.mg-tray__mini>i,.mg-tray__chev{transition:none}}',
    'html[data-appearance="dark"] .mg-tray{background:#1e293b;color:#e2e8f0;border-color:rgba(255,255,255,.12)}',
    'html[data-appearance="dark"] .mg-tray__head{background:color-mix(in srgb,var(--org-primary-color,#0d9488) 22%,#1e293b);color:#f8fafc}',
    'html[data-appearance="dark"] .mg-tray__clear,html[data-appearance="dark"] .mg-tray__detail,html[data-appearance="dark"] .mg-tray__lines,html[data-appearance="dark"] .mg-tray__ico,html[data-appearance="dark"] .mg-tray__x{color:#94a3b8}',
    'html[data-appearance="dark"] .mg-tray__row{border-top-color:rgba(255,255,255,.1)}',
    'html[data-appearance="dark"] .mg-tray__track{background:rgba(255,255,255,.14)}',
    '@media print{.mg-tray{display:none}}'
  ].join('');

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  // ---------------------------------------------------------------- the tray itself
  function buildTray() {
    var items = [];
    var nextId = 1;
    var root = null, head, titleEl, mini, miniFill, body, bar, clearBtn, list;
    var jobs = []; // { handle, spec, misses }
    var pollTimer = null;
    var minimised = store('get', OPEN_KEY) === 'min';
    var paintQueued = false;

    function mount() {
      if (root || !document.body) return;
      if (!document.getElementById('mg-tray-css')) {
        var st = document.createElement('style');
        st.id = 'mg-tray-css';
        st.textContent = CSS;
        document.head.appendChild(st);
      }
      root = el('section', 'mg-tray');
      root.setAttribute('role', 'region');
      // In the browser's top layer: above every pop-up, drawer and dialog, however they are layered.
      root.setAttribute('popover', 'manual');
      root.setAttribute('aria-label', 'Uploads and downloads');
      root.hidden = true;
      head = el('button', 'mg-tray__head');
      head.type = 'button';
      titleEl = el('span', 'mg-tray__title');
      titleEl.setAttribute('aria-live', 'polite');
      var chev = el('span', 'mg-tray__chev');
      chev.innerHTML = ICONS.chevron;
      head.appendChild(titleEl);
      head.appendChild(chev);
      head.addEventListener('click', function () { setMin(!minimised); });
      mini = el('div', 'mg-tray__mini');
      miniFill = document.createElement('i');
      mini.appendChild(miniFill);
      body = el('div', 'mg-tray__body');
      bar = el('div', 'mg-tray__bar');
      clearBtn = el('button', 'mg-tray__clear', 'Clear all');
      clearBtn.type = 'button';
      clearBtn.addEventListener('click', clearFinished);
      bar.appendChild(clearBtn);
      list = el('ul', 'mg-tray__list');
      body.appendChild(bar);
      body.appendChild(list);
      root.appendChild(head);
      root.appendChild(mini);
      root.appendChild(body);
      document.body.appendChild(root);
      head.setAttribute('aria-expanded', String(!minimised));
      root.classList.toggle('is-min', minimised);
    }

    // Shown in the top layer, and lifted again whenever something newer opens there (a modal dialog), so the
    // tray is always the topmost thing on the page.
    function inTopLayer() {
      try { return root.matches(':popover-open'); } catch (e) { return true; } // no popover support: nothing to lift
    }
    function lift() {
      if (!root || root.hidden || !root.showPopover) return;
      try { if (inTopLayer()) root.hidePopover(); } catch (e) { /* not open */ }
      try { root.showPopover(); } catch (e) { /* the z-index still holds */ }
    }

    function setMin(value) {
      minimised = !!value;
      store('set', OPEN_KEY, minimised ? 'min' : 'open');
      if (!root) return;
      root.classList.toggle('is-min', minimised);
      head.setAttribute('aria-expanded', String(!minimised));
    }

    function schedule() {
      if (paintQueued) return;
      paintQueued = true;
      (window.requestAnimationFrame || setTimeout)(function () { paintQueued = false; paintAll(); });
    }

    function paintItem(it) {
      it.row.className = 'mg-tray__row is-' + it.status;
      it.ico.innerHTML = it.status === 'done' ? ICONS.check : it.status === 'error' ? ICONS.alert : (it.kind === 'job' ? ICONS.job : ICONS.file);
      if (it.nameEl.textContent !== it.title) it.nameEl.textContent = it.title;
      it.nameEl.title = it.title;
      it.detailEl.hidden = !it.detail;
      if (it.detailEl.textContent !== (it.detail || '')) it.detailEl.textContent = it.detail || '';
      var busy = it.status === 'running';
      it.track.hidden = !busy;
      if (busy) {
        var indeterminate = it.progress == null;
        it.fill.classList.toggle('is-busy', indeterminate);
        it.fill.style.width = indeterminate ? '' : Math.max(2, Math.min(100, Math.round(it.progress * 100))) + '%';
      }
      it.x.setAttribute('aria-label', busy ? (it.cancel ? 'Cancel ' + it.title : 'Hide ' + it.title) : 'Dismiss ' + it.title);
      it.x.hidden = busy && !it.cancel && it.kind === 'job' ? true : false;
      it.linesEl.hidden = !(it.lines && it.lines.length);
      if (it.linesDrawn !== it.lines) {
        it.linesDrawn = it.lines;
        it.linesEl.textContent = '';
        (it.lines || []).forEach(function (line) {
          var li = el('li', line.tone === 'fail' ? 'is-fail' : line.tone === 'ok' ? 'is-ok' : '', line.text);
          it.linesEl.appendChild(li);
        });
      }
    }

    function headline() {
      var running = items.filter(function (i) { return i.status === 'running'; });
      var failed = items.filter(function (i) { return i.status === 'error'; }).length;
      if (running.length) {
        var kinds = {};
        running.forEach(function (i) { kinds[i.kind] = true; });
        var only = Object.keys(kinds).length === 1 ? Object.keys(kinds)[0] : '';
        var n = running.length;
        var text = only === 'upload' ? 'Uploading ' + n + (n === 1 ? ' item' : ' items')
          : only === 'download' ? 'Downloading ' + n + (n === 1 ? ' item' : ' items')
          : n + (n === 1 ? ' task' : ' tasks') + ' in progress';
        return failed ? text + ' · ' + failed + ' failed' : text;
      }
      if (failed) return failed === 1 ? '1 failed' : failed + ' failed';
      return items.length === 1 ? 'Finished' : 'All finished';
    }

    function paintAll() {
      mount();
      if (!root) return;
      items.forEach(paintItem);
      var wasHidden = root.hidden;
      root.hidden = !items.length;
      if (!root.hidden && (wasHidden || !inTopLayer())) lift();
      if (root.hidden && root.hidePopover) { try { root.hidePopover(); } catch (e) { /* not open */ } }
      var failed = items.some(function (i) { return i.status === 'error'; });
      root.classList.toggle('has-error', failed);
      titleEl.textContent = headline();
      clearBtn.parentNode.hidden = !items.some(function (i) { return i.status !== 'running'; });
      var running = items.filter(function (i) { return i.status === 'running'; });
      var known = running.filter(function (i) { return i.progress != null; });
      mini.classList.toggle('is-on', running.length > 0);
      miniFill.style.width = known.length ? Math.round(known.reduce(function (s, i) { return s + i.progress; }, 0) / known.length * 100) + '%' : '35%';
    }

    function dropItem(it) {
      var at = items.indexOf(it);
      if (at < 0) return;
      items.splice(at, 1);
      if (it.row && it.row.parentNode) it.row.parentNode.removeChild(it.row);
      clearTimeout(it.timer);
      schedule();
    }

    function clearFinished() {
      items.slice().forEach(function (it) { if (it.status !== 'running') dropItem(it); });
    }

    function add(opts) {
      mount();
      opts = opts || {};
      var it = {
        id: nextId++, kind: opts.kind || 'upload', title: String(opts.title || 'File'), detail: opts.detail || '',
        progress: opts.progress == null ? null : Number(opts.progress), status: 'running', cancel: typeof opts.cancel === 'function' ? opts.cancel : null,
        sticky: !!opts.sticky, lines: null
      };
      it.row = el('li', 'mg-tray__row');
      var line = el('div', 'mg-tray__line');
      it.ico = el('span', 'mg-tray__ico');
      it.nameEl = el('span', 'mg-tray__name');
      it.x = el('button', 'mg-tray__x');
      it.x.type = 'button';
      it.x.innerHTML = ICONS.x;
      it.x.addEventListener('click', function () {
        if (it.status === 'running' && it.cancel) { try { it.cancel(); } catch (e) { /* already ended */ } return; }
        dropItem(it);
      });
      line.appendChild(it.ico);
      line.appendChild(it.nameEl);
      line.appendChild(it.x);
      it.detailEl = el('div', 'mg-tray__detail');
      it.linesEl = el('ul', 'mg-tray__lines');
      it.track = el('div', 'mg-tray__track');
      it.fill = el('i', 'mg-tray__fill');
      it.track.appendChild(it.fill);
      it.row.appendChild(line);
      it.row.appendChild(it.detailEl);
      it.row.appendChild(it.linesEl);
      it.row.appendChild(it.track);
      items.push(it);
      list.appendChild(it.row);
      // A new task opens a minimised tray: people should see something started.
      if (root && !root.hidden) lift();
      if (minimised && !opts.quiet) setMin(false);
      paintAll();

      var handle = {
        id: it.id,
        update: function (patch) {
          if (it.status !== 'running' || !patch) return;
          if (patch.title != null) it.title = String(patch.title);
          if (patch.detail != null) it.detail = String(patch.detail);
          if ('progress' in patch) it.progress = patch.progress == null ? null : Number(patch.progress);
          schedule();
        },
        done: function (detail, extra) {
          if (it.status !== 'running') return;
          it.status = 'done';
          it.detail = detail == null ? 'Done' : String(detail);
          it.progress = 1;
          it.lines = extra && extra.lines || null;
          if (extra && extra.sticky) it.sticky = true;
          paintAll();
          if (!it.sticky && !(it.lines && it.lines.length)) it.timer = setTimeout(function () { dropItem(it); }, DONE_LINGER_MS);
        },
        fail: function (message, extra) {
          if (it.status !== 'running') return;
          it.status = 'error';
          it.detail = String(message || 'Something went wrong.');
          it.lines = extra && extra.lines || null;
          if (minimised) setMin(false);
          paintAll();
        },
        remove: function () { dropItem(it); },
        running: function () { return it.status === 'running'; }
      };
      return handle;
    }

    // ------------------------------------------------------------ server jobs
    var INTERPRET = {
      // A send that became a job (utils/sendJobs.js): report cards, a message to parents.
      'report-send': function (reply) {
        if (reply.state !== 'done') {
          var total = Number(reply.total) || 0;
          if (reply.stage === 'sending') return { state: 'running', progress: 1, detail: 'Sending messages...' };
          return { state: 'running', progress: total ? (Number(reply.made) || 0) / total : null, detail: total ? 'Making report cards ' + (Number(reply.made) || 0) + ' of ' + total : 'Preparing...' };
        }
        var result = reply.result || {};
        var lines = (result.lines || []).map(function (l) { return { text: String(l.text || ''), tone: l.tone }; });
        if (result.protection && result.protection.code) lines.push({ text: 'Link code: ' + result.protection.code + ' (shown only now, write it down)', tone: 'ok' });
        var ok = Number(reply.status) < 400 && result.success !== false;
        if (!lines.length && result.message) lines.push({ text: String(result.message), tone: ok ? 'ok' : 'fail' });
        return { state: ok ? 'done' : 'error', detail: ok ? 'Finished' : 'Not everything went through', lines: lines };
      },
      // A Mail Room send (or a send again): its history rows counted by status.
      'mailroom': function (reply, spec) {
        var total = Number(reply.total) || 0, pending = Number(reply.pending) || 0;
        var sent = Number(reply.sent) || 0, failed = Number(reply.failed) || 0;
        var stale = Date.now() - Number(spec.at || 0) > 15 * 60 * 1000;
        if (total && pending > 0 && !stale) {
          spec.most = Math.max(spec.most || 0, pending);
          var settled = Math.max(0, (spec.most || pending) - pending);
          return { state: 'running', progress: (spec.most ? settled / spec.most : null), detail: 'Sending... ' + (sent + failed) + ' of ' + total };
        }
        var lines = [];
        if (sent) lines.push({ text: 'Sent to ' + sent + (sent === 1 ? ' person.' : ' people.'), tone: 'ok' });
        if (failed) lines.push({ text: failed + (failed === 1 ? ' could not be sent.' : ' could not be sent.'), tone: 'fail' });
        (reply.reasons || []).forEach(function (r) { lines.push({ text: String(r), tone: 'fail' }); });
        if (pending) lines.push({ text: pending + ' still waiting. Check History in a moment.', tone: 'fail' });
        if (!total) lines.push({ text: 'Nothing was found for this send. Check History.', tone: 'fail' });
        return { state: failed || pending || !total ? 'error' : 'done', detail: failed || pending || !total ? 'Not everything went through' : 'Finished', lines: lines };
      }
    };

    function persistJobs() {
      store('set', JOBS_KEY, JSON.stringify(jobs.map(function (j) { return { kind: j.spec.kind, title: j.spec.title, url: j.spec.url, at: j.spec.at }; })));
    }

    function watch(spec, resuming) {
      if (!spec || !spec.url || !INTERPRET[spec.kind]) return null;
      for (var k = 0; k < jobs.length; k++) if (jobs[k].spec.url === spec.url) return jobs[k].handle;
      spec.at = spec.at || Date.now();
      var handle = add({ kind: 'job', title: spec.title || 'Working', detail: spec.detail || 'Starting...', sticky: true, quiet: resuming });
      jobs.push({ handle: handle, spec: spec, misses: 0 });
      persistJobs();
      pollSoon(600);
      return handle;
    }

    function finishJob(job, outcome) {
      var at = jobs.indexOf(job);
      if (at >= 0) jobs.splice(at, 1);
      persistJobs();
      if (outcome.state === 'error') job.handle.fail(outcome.detail, { lines: outcome.lines });
      else job.handle.done(outcome.detail, { lines: outcome.lines, sticky: true });
      try { window.dispatchEvent(new CustomEvent('managira:tray-job', { detail: { kind: job.spec.kind, state: outcome.state } })); } catch (e) { /* old browser */ }
    }

    function pollSoon(ms) {
      if (pollTimer || !jobs.length) return;
      pollTimer = setTimeout(pollOnce, ms);
    }

    function pollOnce() {
      pollTimer = null;
      if (!jobs.length || !rawFetch) return;
      Promise.all(jobs.slice().map(function (job) {
        return rawFetch(job.spec.url, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json', 'X-Managira-Tray': 'off' } })
          .then(function (res) {
            if (res.status === 404) return { job: job, gone: true };
            return res.json().then(function (reply) { return { job: job, reply: reply }; });
          })
          .catch(function () { return { job: job, lost: true }; });
      })).then(function (answers) {
        answers.forEach(function (a) {
          var job = a.job;
          if (jobs.indexOf(job) < 0) return;
          if (a.gone) return finishJob(job, { state: 'error', detail: 'This is no longer being tracked (the server restarted). Check Report history to see what went out.' });
          if (a.lost || !a.reply) {
            job.misses += 1;
            if (job.misses > 40) finishJob(job, { state: 'error', detail: 'Lost contact with the server. Check Report history to see what went out.' });
            return;
          }
          job.misses = 0;
          var out = INTERPRET[job.spec.kind](a.reply, job.spec);
          if (out.state === 'running') job.handle.update({ detail: out.detail, progress: out.progress });
          else finishJob(job, out);
        });
        pollSoon(document.hidden ? 5000 : 1500);
      });
    }

    // A reload in the middle of a send carries on showing it.
    function resume() {
      var saved = [];
      try { saved = JSON.parse(store('get', JOBS_KEY) || '[]'); } catch (e) { saved = []; }
      saved.forEach(function (spec) {
        if (spec && spec.url && Date.now() - Number(spec.at || 0) < 60 * 60 * 1000) watch(spec, true);
      });
    }

    // Closing the tab or reloading while a file is going up or coming down loses it: ask first.
    window.addEventListener('beforeunload', function (e) {
      var live = items.some(function (i) { return i.status === 'running' && i.kind !== 'job'; });
      if (!live) return;
      e.preventDefault();
      e.returnValue = '';
    });

    // ------------------------------------------------------------ work the tray runs itself
    // Uploads and downloads started here (a form with a big file, a file link) run a few at a time, so many
    // together stay quick and never crowd out the page's own requests; the rest wait their turn.
    var MAX_AT_ONCE = 3, runningNow = 0, waiting = [];
    function pump() {
      while (runningNow < MAX_AT_ONCE && waiting.length) {
        var next = waiting.shift();
        runningNow += 1;
        next.start(function () { runningNow = Math.max(0, runningNow - 1); pump(); });
      }
    }
    function enqueue(job) { waiting.push(job); pump(); }
    function leaveQueue(job) { var at = waiting.indexOf(job); if (at >= 0) waiting.splice(at, 1); return at >= 0; }

    function plainFailure(status, payload, what) {
      var said = payload && (payload.message || payload.error);
      if (typeof said === 'string' && said.trim() && said.length < 240) return said.trim();
      if (status === 413) return 'The file is too large.';
      if (status === 401) return 'Your sign-in ended. Sign in again and retry.';
      if (status === 403) return "You don't have permission to do this.";
      if (status === 404) return what === 'download' ? 'The file was not found.' : 'This could not be found.';
      if (status >= 500) return 'Something went wrong on our side. Please try again.';
      if (!status) return 'The connection was lost. Please try again.';
      return what === 'download' ? 'It could not be downloaded.' : 'It could not be uploaded.';
    }
    function parse(text) { try { var p = JSON.parse(text); return p && typeof p === 'object' ? p : null; } catch (e) { return null; } }
    function bytesText(n) { return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B'; }

    // spec: { url, data (FormData), files: { count, bytes, name }, onSettled({ ok, redirect }) }
    function upload(spec) {
      var files = spec.files || { count: 0, bytes: 0, name: '' };
      var xhr = null, cancelled = false, settled = false, release = null;
      var job = {};
      function settle(result) {
        if (settled) return;
        settled = true;
        if (release) release();
        try { if (spec.onSettled) spec.onSettled(result); } catch (e) { /* the page that asked is gone */ }
      }
      var handle = add({
        kind: 'upload', title: files.count > 1 ? files.count + ' files' : (files.name || 'Upload'), detail: 'Waiting...', progress: null,
        cancel: function () {
          cancelled = true;
          if (xhr) xhr.abort();
          else if (leaveQueue(job)) { handle.remove(); settle({ ok: false, cancelled: true }); }
        }
      });
      job.start = function (done) {
        release = done;
        if (cancelled) { settle({ ok: false, cancelled: true }); return; }
        handle.update({ detail: bytesText(files.bytes), progress: 0 });
        xhr = new XMLHttpRequest();
        xhr.open('POST', spec.url);
        xhr.setRequestHeader('X-Managira-Background', '1');
        xhr.setRequestHeader('X-Managira-Tray', 'off');
        if (xhr.upload) xhr.upload.addEventListener('progress', function (e) {
          if (e.lengthComputable && e.total) handle.update({ progress: Math.min(1, e.loaded / e.total), detail: Math.round(Math.min(1, e.loaded / e.total) * 100) + '% of ' + bytesText(files.bytes) });
        });
        xhr.addEventListener('abort', function () { handle.remove(); settle({ ok: false, cancelled: true }); });
        xhr.addEventListener('error', function () { handle.fail(plainFailure(0)); settle({ ok: false }); });
        xhr.addEventListener('timeout', function () { handle.fail(plainFailure(0)); settle({ ok: false }); });
        xhr.addEventListener('load', function () {
          var payload = parse(xhr.responseText);
          var redirect = payload && typeof payload.redirect === 'string' ? payload.redirect : '';
          if (/\/(account|hub)\/login|\/admin\/login/i.test(redirect)) { handle.fail(plainFailure(401)); return settle({ ok: false }); }
          if (xhr.status >= 400 || (payload && payload.success === false)) { handle.fail(plainFailure(xhr.status, payload)); return settle({ ok: false, message: payload && payload.message }); }
          handle.done(payload && payload.message && payload.message.length < 120 ? payload.message : 'Uploaded');
          settle({ ok: true, redirect: redirect, html: payload ? '' : String(xhr.responseText || '').slice(0, 4000) });
        });
        xhr.send(spec.data);
      };
      enqueue(job);
      return handle;
    }

    function nativeDownload(url, name) {
      var a = document.createElement('a');
      a.href = url;
      a.setAttribute('download', name || '');
      a.setAttribute('data-mg-native', '1');
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { if (a.parentNode) a.parentNode.removeChild(a); }, 1000);
    }

    // spec: { url, method, body, headers, filename, title }
    function download(spec) {
      var controller = window.AbortController ? new AbortController() : null;
      var cancelled = false, release = null, settled = false;
      var job = {};
      function finish() { if (settled) return; settled = true; if (release) release(); }
      var guess = spec.filename || decodeURIComponent(String(spec.url || '').split('?')[0].split('/').pop() || '') || 'File';
      var handle = add({
        kind: 'download', title: spec.title || guess, detail: 'Waiting...', progress: null,
        cancel: function () { cancelled = true; if (controller) controller.abort(); if (leaveQueue(job)) { handle.remove(); finish(); } }
      });
      job.start = function (done) {
        release = done;
        if (cancelled) { handle.remove(); return finish(); }
        handle.update({ detail: 'Preparing...' });
        var headers = { 'X-Managira-Tray': 'off' };
        Object.keys(spec.headers || {}).forEach(function (k) { headers[k] = spec.headers[k]; });
        rawFetch(spec.url, { method: spec.method || 'GET', body: spec.body, headers: headers, credentials: 'same-origin', signal: controller ? controller.signal : undefined })
          .then(function (res) {
            if (res.redirected && /\/login/i.test(res.url)) throw { plain: plainFailure(401) };
            var type = String(res.headers.get('content-type') || '');
            var disposition = res.headers.get('content-disposition') || '';
            if (!res.ok) return res.text().then(function (t) { throw { plain: plainFailure(res.status, parse(t), 'download') }; });
            // A page (not a file) came back: a message, not something to save.
            if (/text\/html/i.test(type) && !/attachment/i.test(disposition)) throw { plain: plainFailure(200, null, 'download') };
            var name = (disposition.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i) || [])[1] || guess;
            try { name = decodeURIComponent(name); } catch (e) { /* as sent */ }
            handle.update({ title: spec.title || name });
            var total = Number(res.headers.get('content-length')) || 0;
            var chunks = [], got = 0;
            function save() {
              var blob = new Blob(chunks, { type: type || 'application/octet-stream' });
              var url = URL.createObjectURL(blob);
              var a = document.createElement('a');
              a.href = url;
              a.download = name;
              a.style.display = 'none';
              document.body.appendChild(a);
              a.click();
              setTimeout(function () { URL.revokeObjectURL(url); if (a.parentNode) a.parentNode.removeChild(a); }, 4000);
              handle.done('Downloaded · ' + bytesText(got));
              finish();
            }
            if (!res.body || !res.body.getReader) {
              return res.blob().then(function (blob) { chunks.push(blob); got = blob.size; save(); });
            }
            var reader = res.body.getReader();
            return (function pull() {
              return reader.read().then(function (chunk) {
                if (chunk.done) return save();
                chunks.push(chunk.value);
                got += chunk.value.length;
                handle.update(total ? { progress: Math.min(1, got / total), detail: Math.round(Math.min(1, got / total) * 100) + '% of ' + bytesText(total) } : { detail: bytesText(got) });
                return pull();
              });
            })();
          })
          .catch(function (error) {
            if (cancelled) { handle.remove(); return finish(); }
            if (error && error.plain) { handle.fail(error.plain); return finish(); }
            // The browser refused to read it here (a file kept elsewhere, a lost connection): a plain link still works.
            if ((spec.method || 'GET') === 'GET' && navigator.onLine !== false) {
              nativeDownload(spec.url, spec.filename || '');
              handle.done("Started in your browser's downloads");
            } else handle.fail(plainFailure(0, null, 'download'));
            finish();
          });
      };
      enqueue(job);
      return handle;
    }

    // A send that finished before the page needed the tray: one finished row, so every send is on record here.
    function record(title, outcome) {
      var h = add({ kind: 'job', title: title, detail: '', sticky: true });
      if (outcome.state === 'error') h.fail(outcome.detail, { lines: outcome.lines });
      else h.done(outcome.detail, { lines: outcome.lines, sticky: true });
      return h;
    }
    // The same reading of a finished send answer the job path uses.
    function recordSend(title, body, status) {
      var out = INTERPRET['report-send']({ state: 'done', status: status || 200, result: body || {} });
      return record(title, out);
    }

    // A modal dialog makes everything outside it unclickable, the tray included. While one is open the tray
    // moves inside it (and back when it closes), so it stays on top AND usable.
    var watcher = null;
    function stopWatch() { if (watcher) { watcher.disconnect(); watcher = null; } }
    // Back to the page: when its dialog closed, or was taken out of the page while still open (then the tray
    // went with it). Another modal dialog still open keeps it, so it is never left underneath one.
    function home() {
      if (!root || !document.body) return;
      var host = root.parentNode;
      var stuck = !root.isConnected || (host && host.nodeName === 'DIALOG' && !host.open);
      if (!stuck) return;
      var next = null;
      try { var open = document.querySelectorAll('dialog:modal'); next = open.length ? open[open.length - 1] : null; } catch (e) { next = null; }
      if (next && next !== host) { next.appendChild(root); } else { document.body.appendChild(root); stopWatch(); }
      lift();
    }
    function dock(dialog) {
      if (!root || !dialog || root.parentNode === dialog) return;
      dialog.appendChild(root);
      var back = function () { dialog.removeEventListener('close', back); home(); };
      dialog.addEventListener('close', back);
      // Watched only while docked: a dialog removed from the page while open takes the tray with it.
      stopWatch();
      if (window.MutationObserver) {
        watcher = new MutationObserver(function () { if (!root.isConnected) home(); });
        watcher.observe(document.documentElement, { childList: true, subtree: true });
      }
      lift();
    }
    window.__mgTrayDock = dock;
    window.__mgTrayLift = lift;
    var api = { __v: 2, add: add, watch: watch, clear: clearFinished, upload: upload, download: download, record: record, recordSend: recordSend };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { mount(); resume(); });
    else { mount(); resume(); }
    return api;
  }

  // ---------------------------------------------------------------- the right tray (this window's or the top's)
  var api = null;
  try {
    if (window.top !== window && window.top.ManagiraTray && window.top.ManagiraTray.__v) api = window.top.ManagiraTray;
  } catch (e) { api = null; }
  if (!api) api = buildTray();
  window.ManagiraTray = api;

  // A modal dialog opened after the tray would sit above it in the top layer: lift the tray again.
  if (window.HTMLDialogElement && HTMLDialogElement.prototype.showModal) {
    var showModal = HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal = function () {
      var result = showModal.apply(this, arguments);
      var self = this;
      try {
        var host = window.top && window.top.__mgTrayDock ? window.top : window;
        // A dialog in a frame is inside that frame, which the tray (in the top window) already covers.
        if (host === window && window.__mgTrayDock) window.__mgTrayDock(self);
      } catch (e) { /* the tray stays where it is */ }
      return result;
    };
  }

  // ---------------------------------------------------------------- picking up uploads and downloads
  var live = []; // handles this window started: stopped if this window goes away
  window.addEventListener('pagehide', function () {
    live.forEach(function (h) { if (h.running()) h.fail('Stopped because the page was closed.'); });
  });

  function filesIn(body) {
    var out = { count: 0, bytes: 0, name: '' };
    try {
      if (!(window.FormData && body instanceof FormData)) return out;
      body.forEach(function (value) {
        if (window.File && value instanceof File && value.name && value.size > 0) {
          out.count += 1;
          out.bytes += value.size;
          if (!out.name) out.name = value.name;
        }
      });
    } catch (e) { return { count: 0, bytes: 0, name: '' }; }
    return out;
  }

  function sizeText(bytes) {
    if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + ' MB';
    if (bytes >= 1024) return Math.round(bytes / 1024) + ' KB';
    return bytes + ' B';
  }

  function failureText(status, payload) {
    var said = payload && (payload.message || payload.error);
    if (typeof said === 'string' && said.trim() && said.length < 240) return said.trim();
    if (status === 413) return 'The file is too large.';
    if (status === 401) return 'Your sign-in ended. Sign in again and retry.';
    if (status === 403) return "You don't have permission to do this.";
    if (status >= 500) return 'Something went wrong on our side. Please try again.';
    if (!status) return 'The connection was lost. Please try again.';
    return 'It could not be uploaded.';
  }

  function titleFor(files) {
    return files.count > 1 ? files.count + ' files' : files.name;
  }

  // A tracked upload: appears after a second, or at once if it fails.
  function startUpload(files, cancel) {
    var state = { handle: null, timer: null, progress: null, ended: false };
    function show() {
      if (state.handle || state.ended) return;
      state.handle = api.add({ kind: 'upload', title: titleFor(files), detail: sizeText(files.bytes), progress: state.progress, cancel: cancel });
      live.push(state.handle);
    }
    state.timer = setTimeout(show, SHOW_AFTER_MS);
    return {
      progress: function (fraction) { state.progress = fraction; if (state.handle) state.handle.update({ progress: fraction, detail: Math.round(fraction * 100) + '% of ' + sizeText(files.bytes) }); },
      done: function () { state.ended = true; clearTimeout(state.timer); if (state.handle) state.handle.done('Uploaded'); },
      fail: function (message) { state.ended = true; clearTimeout(state.timer); if (!state.handle) { state.ended = false; show(); state.ended = true; } state.handle.fail(message); },
      cancelled: function () { state.ended = true; clearTimeout(state.timer); if (state.handle) state.handle.remove(); }
    };
  }

  function says(text) {
    try { var p = JSON.parse(text); return p && typeof p === 'object' ? p : null; } catch (e) { return null; }
  }

  // XMLHttpRequest: real progress.
  if (window.XMLHttpRequest) {
    var X = XMLHttpRequest.prototype;
    var xSend = X.send, xSetHeader = X.setRequestHeader;
    X.setRequestHeader = function (name) {
      try { if (/^x-managira-tray$/i.test(String(name))) this.__mgOff = true; } catch (e) { /* ignore */ }
      return xSetHeader.apply(this, arguments);
    };
    X.send = function (body) {
      try {
        var files = this.__mgOff ? { count: 0 } : filesIn(body);
        if (files.count) {
          var xhr = this;
          var job = startUpload(files, function () { xhr.abort(); });
          if (xhr.upload) xhr.upload.addEventListener('progress', function (e) { if (e.lengthComputable && e.total) job.progress(Math.min(1, e.loaded / e.total)); });
          xhr.addEventListener('abort', function () { job.cancelled(); });
          xhr.addEventListener('loadend', function () {
            if (xhr.__mgSettled) return;
            xhr.__mgSettled = true;
            if (xhr.status === 0) return job.fail(failureText(0));
            var payload = null;
            try { if (!xhr.responseType || xhr.responseType === 'text') payload = says(xhr.responseText); else if (xhr.responseType === 'json') payload = xhr.response; } catch (e) { payload = null; }
            if (xhr.status >= 400 || (payload && payload.success === false)) return job.fail(failureText(xhr.status, payload));
            job.done();
          });
        }
      } catch (e) { /* tracking never stops a request */ }
      return xSend.apply(this, arguments);
    };
  }

  // fetch: an upload has no byte progress, so it shows as working; an attachment shows its bytes.
  function optedOut(input, init) {
    try {
      var headers = (init && init.headers) || (input && typeof input === 'object' && input.headers);
      if (!headers) return false;
      if (typeof headers.get === 'function') return /off/i.test(headers.get('X-Managira-Tray') || '');
      if (Array.isArray(headers)) return headers.some(function (h) { return /^x-managira-tray$/i.test(h[0]); });
      return Object.keys(headers).some(function (k) { return /^x-managira-tray$/i.test(k); });
    } catch (e) { return false; }
  }

  function followDownload(res) {
    var disposition = res.headers.get('content-disposition') || '';
    if (!/attachment/i.test(disposition) || !res.body || !res.clone) return;
    var name = (disposition.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i) || [])[1] || 'File';
    try { name = decodeURIComponent(name); } catch (e) { /* keep as sent */ }
    var total = Number(res.headers.get('content-length')) || 0;
    var reader = res.clone().body.getReader();
    var handle = api.add({ kind: 'download', title: name, detail: total ? '0% of ' + sizeText(total) : 'Downloading...', progress: total ? 0 : null, quiet: true });
    live.push(handle);
    var got = 0;
    (function pump() {
      reader.read().then(function (chunk) {
        if (chunk.done) return handle.done('Downloaded' + (got ? ' · ' + sizeText(got) : ''));
        got += chunk.value.length;
        handle.update(total ? { progress: Math.min(1, got / total), detail: Math.round(Math.min(1, got / total) * 100) + '% of ' + sizeText(total) } : { detail: sizeText(got) });
        pump();
      }).catch(function () { handle.fail('The download was interrupted. Please try again.'); });
    })();
  }

  // A form with a big file is sent by the tray in the background: the page isn't held while it goes up, the
  // person can open another page, and an error comes back as words with the form left as it was.
  // Only forms marked data-bg-upload (their handler answers with a flash and a redirect, which the server
  // turns into JSON for such a request: middleware/backgroundForms.js). Small files, forms that ask for a
  // human check and forms that open another window or site go the ordinary way.
  var BG_MIN_BYTES = 1048576;
  function formSpec(form) {
    try {
      if (!form || form.tagName !== 'FORM' || !api.upload) return null;
      if (String(form.getAttribute('method') || 'get').toLowerCase() !== 'post') return null;
      if (!/multipart/i.test(form.getAttribute('enctype') || '')) return null;
      if (!form.hasAttribute('data-bg-upload') || form.hasAttribute('data-human-check')) return null;
      var target = form.getAttribute('target');
      if (target && target !== '_self') return null;
      var action = new URL(form.getAttribute('action') || window.location.href, window.location.href);
      if (action.origin !== window.location.origin) return null;
      var files = { count: 0, bytes: 0, name: '' };
      Array.prototype.forEach.call(form.querySelectorAll('input[type=file]'), function (input) {
        Array.prototype.forEach.call(input.files || [], function (f) {
          if (f && f.name && f.size > 0) { files.count += 1; files.bytes += f.size; if (!files.name) files.name = f.name; }
        });
      });
      return files.bytes >= BG_MIN_BYTES ? { url: action.href, files: files } : null;
    } catch (e) { return null; }
  }

  function sendFormInBackground(form, spec, submitter) {
    var data;
    try { data = submitter ? new FormData(form, submitter) : new FormData(form); } catch (e) { data = new FormData(form); }
    var win = window;
    var buttons = Array.prototype.filter.call(form.querySelectorAll('button[type=submit],button:not([type]),input[type=submit]'), function (b) { return !b.disabled; });
    form.__mgBusy = true;
    buttons.forEach(function (b) { b.disabled = true; });
    var tell = function (phase) { try { form.dispatchEvent(new CustomEvent('managira:bg-upload', { bubbles: true, detail: { phase: phase } })); } catch (e) { /* old browser */ } };
    api.upload({
      url: spec.url, data: data, files: spec.files,
      onSettled: function (result) {
        form.__mgBusy = false;
        buttons.forEach(function (b) { b.disabled = false; });
        if (!result.ok) { tell('failed'); return; }
        tell('done');
        // A drawer's save answers with a small page that tells the window around it to refresh and close.
        if (result.html && /managiraDrawer(Saved|Close)/.test(result.html) && form.isConnected && !win.closed && win.parent !== win) {
          try {
            var said = result.html.match(/drawerId:\s*("[^"]*")/);
            win.parent.postMessage({ managiraDrawerSaved: /managiraDrawerSaved/.test(result.html), managiraDrawerClose: /managiraDrawerClose/.test(result.html), drawerId: said ? JSON.parse(said[1]) : '' }, win.location.origin);
          } catch (e) { /* stay */ }
          return;
        }
        // Open what the form would have opened, but only if the person is still on that page.
        if (result.redirect && form.isConnected && !win.closed) {
          try {
            var to = new URL(result.redirect, win.location.href);
            if (to.origin === win.location.origin) win.location.assign(to.href);
          } catch (e) { /* stay */ }
        }
      }
    });
    tell('started');
  }

  document.addEventListener('submit', function (e) {
    if (e.defaultPrevented) return;
    var form = e.target;
    if (form && form.__mgBusy) { e.preventDefault(); return; }
    var spec = formSpec(form);
    if (!spec) return;
    e.preventDefault();
    sendFormInBackground(form, spec, e.submitter || null);
  }, false);

  if (window.HTMLFormElement) {
    var formSubmit = HTMLFormElement.prototype.submit;
    HTMLFormElement.prototype.submit = function () {
      try {
        if (this.__mgBusy) return undefined;
        var spec = formSpec(this);
        if (spec) { sendFormInBackground(this, spec, null); return undefined; }
      } catch (e) { /* the ordinary way below */ }
      return formSubmit.apply(this, arguments);
    };
  }

  // A link to a file (a download attribute): fetched here with progress and plain errors, so an error never
  // takes the person to an error page and the page stays usable meanwhile.
  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target && e.target.closest ? e.target.closest('a[download]') : null;
    if (!a || a.hasAttribute('data-mg-native') || !api.download) return;
    var href = a.href || '';
    try {
      var url = new URL(href, window.location.href);
      if (!/^https?:$/.test(url.protocol) || url.origin !== window.location.origin) return;
    } catch (err) { return; }
    e.preventDefault();
    api.download({ url: href, filename: a.getAttribute('download') || '' });
  }, true);

  if (rawFetch) {
    var fetchWrapped = window.fetch;
    window.fetch = function (input, init) {
      var promise = fetchWrapped.apply(this, arguments);
      try {
        if (!optedOut(input, init)) {
          var files = filesIn(init && init.body);
          var job = files.count ? startUpload(files, null) : null;
          promise.then(function (res) {
            try {
              if (job) {
                var type = res.headers.get('content-type') || '';
                if (res.ok && !/json/i.test(type)) job.done();
                else if (res.ok) res.clone().json().then(function (p) { if (p && p.success === false) job.fail(failureText(res.status, p)); else job.done(); }, function () { job.done(); });
                else res.clone().json().then(function (p) { job.fail(failureText(res.status, p)); }, function () { job.fail(failureText(res.status)); });
              }
              if (res.ok) followDownload(res);
            } catch (e) { /* tracking never changes the answer */ }
          }, function () { if (job) job.fail(failureText(0)); });
        }
      } catch (e) { /* tracking never stops a request */ }
      return promise;
    };
  }
})();
