// The optional note on Add student and Edit student (views/partials/studentNoteField.ejs): "Add a note (optional)" opens
// the box and makes the rich text editor the first time (a form cloned for each new student starts with nothing built).
// The editor keeps a hidden field studentNote_<key> in step; an empty note sends nothing. Bound once, by delegation.
(function () {
  'use strict';
  if (window.__managiraStudentNoteField) return;
  window.__managiraStudentNoteField = true;
  document.addEventListener('click', function (event) {
    var open = event.target.closest('[data-snf-open]');
    if (!open) return;
    var box = open.closest('[data-snf]');
    var body = box.querySelector('[data-snf-body]');
    if (!window.ManagiraRichNote) { open.hidden = true; body.hidden = false; return; }
    open.setAttribute('aria-expanded', 'true');
    body.hidden = false;
    var host = body.querySelector('[data-snf-editor]');
    if (!host.dataset.built) {
      host.dataset.built = '1';
      var editor = window.ManagiraRichNote.mount(host, { name: 'studentNote_' + box.getAttribute('data-snf-key'), placeholder: 'Write your note…' });
      editor.area.style.minHeight = '120px';
      editor.focus();
    }
  });
})();
