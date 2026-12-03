// One way to count and preview a text message, for every screen that sends one
// (Mail Room, Notify parents, ...). Mirrors utils/guardianMessaging.js: the server turns curly
// quotes and dashes into plain ones, drops accents and emoji, and counts 160 characters per text
// message (153 each once it needs more than one).
(function () {
  var MAX_SEGMENTS = 4;

  function sanitize(text) {
    return String(text == null ? '' : text)
      .replace(/[—–]/g, '-')
      .replace(/[‘’ʼ`´]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/…/g, '...')
      .replace(/[→←↔]/g, '->')
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/[^\x00-\x7F]/g, '')
      .replace(/[ \t]+/g, ' ')
      .trim();
  }

  function count(text) {
    var value = String(text == null ? '' : text).trim();
    var gsm = /^[\x00-\x7F]*$/.test(value);
    var single = gsm ? 160 : 70;
    var part = gsm ? 153 : 67;
    var length = value.length + (gsm ? (value.match(/[\[\]{}\\^~|]/g) || []).length : 0);
    var segments = !length ? 0 : length <= single ? 1 : Math.ceil(length / part);
    return { length: length, segments: segments };
  }

  // { text: "42 characters, about 1 text message", tooLong: bool, changed: bool }
  function describe(raw) {
    var clean = sanitize(raw);
    var info = count(clean);
    var plural = info.segments === 1 ? '' : 's';
    var text = info.length + ' character' + (info.length === 1 ? '' : 's') + ', about ' + info.segments + ' text message' + plural;
    return {
      text: text,
      tooLong: info.segments > MAX_SEGMENTS,
      changed: clean !== String(raw == null ? '' : raw).trim(),
      clean: clean,
      segments: info.segments,
      length: info.length
    };
  }

  window.ManagiraText = { sanitize: sanitize, count: count, describe: describe, MAX_SEGMENTS: MAX_SEGMENTS };
})();
