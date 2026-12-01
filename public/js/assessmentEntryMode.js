// "How is it marked?" for an assessment: a score, a score that also gives an answer (Yes from 50%,
// No below: feature assessment_answers, opts.answers), or the school's own choices (Yes / No,
// Pass / Fail, anything typed). Used when creating tests
// (one block per test card) and when editing one. See utils/assessmentEntry.js
// for the rules the server applies.
(function () {
  if (window.AssessmentEntryMode) return;

  var PRESETS = [
    { name: 'Yes / No', options: [['Yes', 1], ['No', 0]] },
    { name: 'Pass / Fail', options: [['Pass', 1], ['Fail', 0]] },
    { name: 'Complete / Incomplete', options: [['Complete', 1], ['Incomplete', 0]] },
    { name: 'Met / Not met', options: [['Met', 1], ['Not met', 0]] },
  ];
  var MAX_CHOICES = 10;
  var counter = 0;

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function rowHtml(label, points) {
    return '<div class="aem-row">' +
      '<input type="text" class="aem-row__label" maxlength="40" placeholder="Choice" value="' + esc(label) + '" aria-label="Choice">' +
      '<input type="number" class="aem-row__points" min="0" max="999.99" step="0.01" placeholder="Points" value="' + (points == null ? '' : esc(points)) + '" aria-label="Points">' +
      '<button type="button" class="aem-row__remove" aria-label="Remove" title="Remove">&times;</button>' +
    '</div>';
  }

  var DEFAULT_BANDS = [{ from: 50, to: 100, label: 'Yes' }, { from: 0, to: 49.99, label: 'No' }];
  var BAND_PRESETS = [['Yes', 'No'], ['Pass', 'Fail'], ['Met', 'Not met']];

  function bandRowHtml(band) {
    return '<div class="aem-band">' +
      '<input type="text" class="aem-band__label" maxlength="40" placeholder="Answer" value="' + esc(band.label) + '" aria-label="Answer">' +
      '<input type="number" class="aem-band__from" min="0" max="100" step="0.01" placeholder="From %" value="' + (band.from == null ? '' : esc(band.from)) + '" aria-label="From percent">' +
      '<input type="number" class="aem-band__to" min="0" max="100" step="0.01" placeholder="To %" value="' + (band.to == null ? '' : esc(band.to)) + '" aria-label="To percent">' +
      '<button type="button" class="aem-row__remove aem-band__remove" aria-label="Remove" title="Remove">&times;</button>' +
    '</div>';
  }

  function build(host, opts) {
    counter += 1;
    var name = 'aem-mode-' + counter;
    var initial = opts.initial || {};
    var initialBands = Array.isArray(initial.choiceBands) && initial.choiceBands.length ? initial.choiceBands.slice().sort(function (a, b) { return b.from - a.from; }) : null;
    var mode = initial.entryMode === 'choice' ? 'choice' : (opts.answers && initialBands ? 'answers' : 'score');
    var options = Array.isArray(initial.choiceOptions) && initial.choiceOptions.length ? initial.choiceOptions : [{ label: 'Yes', points: null }, { label: 'No', points: null }];
    var withPoints = options.every(function (o) { return o.points !== null && o.points !== undefined && o.points !== ''; });

    var box = document.createElement('div');
    box.className = 'aem';
    box.innerHTML =
      '<label class="aem__field"><span class="aem__title">How is it marked?</span>' +
        '<select class="aem__select" name="' + name + '" aria-label="How is it marked?"' + (opts.locked && mode === 'choice' ? ' disabled' : '') + '>' +
          '<option value="score"' + (mode === 'score' ? ' selected' : '') + '>A score</option>' +
          (opts.answers ? '<option value="answers"' + (mode === 'answers' ? ' selected' : '') + '>A score, with an answer from it (Yes / No)</option>' : '') +
          (opts.locked && mode !== 'choice' ? '' : '<option value="choice"' + (mode === 'choice' ? ' selected' : '') + '>A choice only (Yes / No, Pass / Fail...)</option>') +
        '</select></label>' +
      (opts.answers ?
      '<div class="aem__bands"' + (mode === 'answers' ? '' : ' hidden') + '>' +
        '<div class="aem__presets"><span>Answers</span>' +
          BAND_PRESETS.map(function (p, i) { return '<button type="button" class="aem__preset aem__band-preset" data-band-preset="' + i + '">' + esc(p[0] + ' / ' + p[1]) + '</button>'; }).join('') +
        '</div>' +
        '<div class="aem-band aem-band--head"><span>Answer</span><span>From %</span><span>To %</span><span></span></div>' +
        '<div class="aem__band-rows">' + (initialBands || DEFAULT_BANDS).map(bandRowHtml).join('') + '</div>' +
        '<button type="button" class="aem__add aem__band-add">+ Add</button>' +
        '<p class="aem__hint aem__band-hint" aria-live="polite"></p>' +
        (opts.locked ? '<p class="aem__note">Saved scores take the new answers when you save.</p>' : '') +
      '</div>' : '') +
      '<div class="aem__choices"' + (mode === 'choice' ? '' : ' hidden') + '>' +
        '<div class="aem__presets">' +
          PRESETS.map(function (p, i) { return '<button type="button" class="aem__preset" data-preset="' + i + '">' + esc(p.name) + '</button>'; }).join('') +
        '</div>' +
        '<label class="aem__points-toggle"><input type="checkbox" class="aem__with-points"' + (withPoints ? ' checked' : '') + '> Points</label>' +
        '<div class="aem__rows">' + options.map(function (o) { return rowHtml(o.label, o.points); }).join('') + '</div>' +
        '<button type="button" class="aem__add">+ Add</button>' +
        '<p class="aem__hint" aria-live="polite" hidden></p>' +
        (opts.locked ? '<p class="aem__note">Results are saved, so this stays Choice.</p>' : '') +
      '</div>';
    return box;
  }

  function attach(host, opts) {
    opts = opts || {};
    if (!host || host.__aem) return host && host.__aem;
    var anchor = opts.insertAfter || host.firstElementChild;
    var box = build(host, opts);
    if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(box, anchor.nextSibling);
    else host.insertBefore(box, host.firstChild);

    var weight = opts.weightInput || host.querySelector('input[name="testWeight[]"], input[name="testWeight"]');
    var maxScore = opts.maxInput || host.querySelector('input[name="maxScore[]"], input[name="maxScore"]');
    var saved = { weight: weight ? weight.value : '', max: maxScore ? maxScore.value : '' };

    // 'score', 'answers' (a score with an answer) or 'choice'.
    function rawMode() {
      var picked = box.querySelector('.aem__select');
      return picked && (picked.value === 'choice' || picked.value === 'answers') ? picked.value : 'score';
    }
    function modeValue() { return rawMode() === 'choice' ? 'choice' : 'score'; }
    function bandRows() { return Array.prototype.slice.call(box.querySelectorAll('.aem-band:not(.aem-band--head)')); }
    function bands() {
      return bandRows().map(function (r) {
        var from = r.querySelector('.aem-band__from').value;
        var to = r.querySelector('.aem-band__to').value;
        return { label: r.querySelector('.aem-band__label').value.replace(/\s+/g, ' ').trim(), from: from === '' ? null : Number(from), to: to === '' ? null : Number(to) };
      }).filter(function (b) { return b.label || b.from !== null || b.to !== null; });
    }
    function bandsError() {
      var list = bands();
      if (list.length < 2) return 'Add at least two answers (for example Yes from 50% and No below).';
      var seen = {};
      for (var i = 0; i < list.length; i++) {
        var b = list[i];
        if (!b.label) return 'Give every band an answer.';
        if (b.from === null || b.to === null || !(b.from >= 0) || !(b.to <= 100) || b.from > b.to) return '"' + b.label + '": percentages run from 0 to 100, and From can\'t be above To.';
        var key = b.label.toLowerCase();
        if (seen[key]) return 'Each band needs its own answer: "' + b.label + '" is listed twice.';
        seen[key] = true;
      }
      var sorted = list.slice().sort(function (a, c) { return a.from - c.from; });
      for (var j = 1; j < sorted.length; j++) if (sorted[j].from <= sorted[j - 1].to) return '"' + sorted[j - 1].label + '" and "' + sorted[j].label + '" overlap.';
      return '';
    }
    function bandHint() {
      var hint = box.querySelector('.aem__band-hint');
      if (!hint) return;
      var err = bandsError();
      var max = maxScore ? Number(maxScore.value) : 0;
      if (err) { hint.textContent = err; hint.classList.add('aem__hint--error'); return; }
      hint.classList.remove('aem__hint--error');
      var list = bands().sort(function (a, c) { return c.from - a.from; });
      hint.textContent = (max > 0 ? 'Out of ' + max + ': ' : '') + list.map(function (b) {
        var f = max > 0 ? Math.round(b.from * max) / 100 : b.from + '%';
        var t = max > 0 ? Math.round(b.to * max) / 100 : b.to + '%';
        return b.label + ' ' + f + ' to ' + t;
      }).join(' · ');
    }
    function withPoints() { return box.querySelector('.aem__with-points').checked; }
    function rows() { return Array.prototype.slice.call(box.querySelectorAll('.aem-row')); }

    function sync() {
      var choice = modeValue() === 'choice';
      box.querySelector('.aem__choices').hidden = !choice;
      var bandBox = box.querySelector('.aem__bands');
      if (bandBox) { bandBox.hidden = rawMode() !== 'answers'; if (rawMode() === 'answers') bandHint(); }
      box.classList.toggle('aem--no-points', choice && !withPoints());
      var hint = box.querySelector('.aem__hint');
      var add = box.querySelector('.aem__choices .aem__add');
      add.hidden = rows().length >= MAX_CHOICES;
      var bandAdd = box.querySelector('.aem__band-add');
      if (bandAdd) bandAdd.hidden = bandRows().length >= MAX_CHOICES;
      if (!choice) {
        if (weight && weight.dataset.aemSet) { weight.value = saved.weight; weight.readOnly = false; delete weight.dataset.aemSet; }
        if (maxScore && maxScore.dataset.aemSet) { maxScore.value = saved.max; maxScore.readOnly = false; delete maxScore.dataset.aemSet; }
        markField(weight, ''); markField(maxScore, '');
        return;
      }
      if (weight && !weight.dataset.aemSet) saved.weight = weight.value;
      if (maxScore && !maxScore.dataset.aemSet) saved.max = maxScore.value;
      if (withPoints()) {
        var top = rows().reduce(function (m, r) { var n = parseFloat(r.querySelector('.aem-row__points').value); return Number.isFinite(n) && n > m ? n : m; }, 0);
        if (weight && weight.dataset.aemSet === 'zero') { weight.value = saved.weight && Number(saved.weight) > 0 ? saved.weight : ''; weight.readOnly = false; delete weight.dataset.aemSet; }
        if (maxScore) { maxScore.value = top > 0 ? String(top) : ''; maxScore.readOnly = true; maxScore.dataset.aemSet = 'top'; }
        markField(weight, ''); markField(maxScore, 'Highest choice');
        hint.textContent = '';
      } else {
        if (weight) { weight.value = '0'; weight.readOnly = true; weight.dataset.aemSet = 'zero'; }
        if (maxScore) { maxScore.value = '0'; maxScore.readOnly = true; maxScore.dataset.aemSet = 'zero'; }
        markField(weight, 'Not counted'); markField(maxScore, 'Not counted');
        hint.textContent = '';
      }
    }

    function markField(input, note) {
      if (!input) return;
      var holder = input.closest('label, .form-group') || input.parentNode;
      var tag = holder.querySelector('.aem-field-note');
      if (!note) { if (tag) tag.remove(); return; }
      if (!tag) { tag = document.createElement('small'); tag.className = 'aem-field-note'; holder.appendChild(tag); }
      tag.textContent = note;
    }

    box.addEventListener('change', sync);
    box.addEventListener('input', function (e) { if (e.target.classList.contains('aem-row__points')) sync(); else if (e.target.closest('.aem-band')) bandHint(); });
    if (maxScore) maxScore.addEventListener('input', bandHint);
    box.addEventListener('click', function (e) {
      var bandPreset = e.target.closest('.aem__band-preset');
      if (bandPreset) {
        var bp = BAND_PRESETS[Number(bandPreset.dataset.bandPreset)];
        box.querySelector('.aem__band-rows').innerHTML = [{ from: 50, to: 100, label: bp[0] }, { from: 0, to: 49.99, label: bp[1] }].map(bandRowHtml).join('');
        sync();
        return;
      }
      if (e.target.closest('.aem__band-add')) {
        if (bandRows().length >= MAX_CHOICES) return;
        box.querySelector('.aem__band-rows').insertAdjacentHTML('beforeend', bandRowHtml({ label: '', from: null, to: null }));
        bandRows()[bandRows().length - 1].querySelector('.aem-band__label').focus();
        sync();
        return;
      }
      var bandRemove = e.target.closest('.aem-band__remove');
      if (bandRemove) {
        if (bandRows().length <= 2) { alert('At least two answers.'); return; }
        bandRemove.closest('.aem-band').remove();
        sync();
        return;
      }
      var preset = e.target.closest('.aem__preset');
      if (preset) {
        var p = PRESETS[Number(preset.dataset.preset)];
        var pts = withPoints();
        box.querySelector('.aem__rows').innerHTML = p.options.map(function (o) { return rowHtml(o[0], pts ? o[1] : null); }).join('');
        sync();
        return;
      }
      if (e.target.closest('.aem__add') && !e.target.closest('.aem__band-add')) {
        if (rows().length >= MAX_CHOICES) return;
        box.querySelector('.aem__rows').insertAdjacentHTML('beforeend', rowHtml('', null));
        var last = rows()[rows().length - 1];
        last.querySelector('.aem-row__label').focus();
        sync();
        return;
      }
      var remove = e.target.closest('.aem-row__remove');
      if (remove && !remove.closest('.aem-band')) {
        if (rows().length <= 2) { alert('At least two choices.'); return; }
        remove.closest('.aem-row').remove();
        sync();
      }
    });

    var api = {
      box: box,
      read: function () {
        // choiceBands is sent only where the school has score answers (opts.answers); an older form leaves them alone.
        var bandsPart = opts.answers ? { choiceBands: rawMode() === 'answers' ? bands() : null } : {};
        if (modeValue() !== 'choice') return Object.assign({ entryMode: 'score', choiceOptions: null }, bandsPart);
        var pts = withPoints();
        return Object.assign(bandsPart, {
          entryMode: 'choice',
          choiceOptions: rows().map(function (r) {
            var label = r.querySelector('.aem-row__label').value.replace(/\s+/g, ' ').trim();
            var raw = r.querySelector('.aem-row__points').value;
            return { label: label, points: pts && raw !== '' ? Number(raw) : null };
          }).filter(function (o) { return o.label; }),
        });
      },
      // An error message, or '' when the choices are fine.
      validate: function () {
        var value = api.read();
        if (rawMode() === 'answers') return bandsError();
        if (value.entryMode !== 'choice') return '';
        var labels = value.choiceOptions.map(function (o) { return o.label.toLowerCase(); });
        if (labels.length < 2) return 'Add at least two choices.';
        if (new Set(labels).size !== labels.length) return 'Choices must differ.';
        if (withPoints()) {
          if (value.choiceOptions.some(function (o) { return o.points === null || !(o.points >= 0); })) return 'Give every choice points, or turn points off.';
          if (!value.choiceOptions.some(function (o) { return o.points > 0; })) return 'One choice needs more than 0 points.';
        }
        return '';
      },
      countsInTotal: function () { return modeValue() !== 'choice' || withPoints(); },
    };
    host.__aem = api;
    sync();
    return api;
  }

  window.AssessmentEntryMode = { attach: attach, PRESETS: PRESETS };
})();
