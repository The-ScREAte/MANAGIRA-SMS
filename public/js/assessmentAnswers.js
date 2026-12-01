// The answer a score earns on an assessment that has bands ("Score with an answer": 50% and above
// is Yes, below is No). One file for the browser and the server (utils/assessmentEntry.js reads
// it), so the gradebook's answer beside a typed score is always the one that gets saved.
// Same shape and rule as the grade scale (score_remarks): the band holding the percentage, else
// the nearest one, a tie going to the higher band.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AssessmentAnswers = api;
})(typeof self !== 'undefined' ? self : this, function () {
  var round2 = function (n) { return Math.round(n * 100) / 100; };

  // bands: [{ from, to, label }] (percent of the score the assessment is out of).
  function answerFor(bands, score, maxScore) {
    if (!Array.isArray(bands) || !bands.length) return null;
    if (score === null || score === undefined || score === '') return null;
    var s = Number(score);
    var max = Number(maxScore);
    if (!isFinite(s) || !(max > 0)) return null;
    var percent = round2((s / max) * 100);
    var best = null;
    var bestDistance = Infinity;
    for (var i = 0; i < bands.length; i++) {
      var band = bands[i];
      var from = Number(band.from);
      var to = Number(band.to);
      var label = String(band.label == null ? '' : band.label).trim();
      if (!label || !isFinite(from) || !isFinite(to)) continue;
      var distance = percent >= from && percent <= to ? 0 : percent < from ? from - percent : percent - to;
      if (best === null || distance < bestDistance || (distance === bestDistance && from > best.from)) {
        best = { from: from, label: label };
        bestDistance = distance;
      }
    }
    return best ? best.label : null;
  }

  return { answerFor: answerFor, round2: round2 };
});
