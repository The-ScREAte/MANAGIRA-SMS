// The review form in the right-hand drawer (views/common/lessonNoteReview.ejs): Reviewed or Needs changes with a required comment.
// The server decides everything (own note, class not inspected, note edited since it was opened); this only sends and says what happened.
(function () {
  'use strict';
  var root = document.querySelector('[data-ln-review]');
  var form = document.querySelector('[data-ln-form]');
  if (!root || !form) return;
  var error = form.querySelector('[data-ln-error]');
  var done = form.querySelector('[data-ln-done]');
  var save = form.querySelector('[data-ln-save]');
  var comment = form.elements.comment;

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    error.textContent = '';
    done.textContent = '';
    var decision = form.elements.decision.value;
    var text = comment.value.trim();
    if (text.length < 3) {
      error.textContent = decision === 'changes' ? 'Say what needs to change.' : 'Add a short comment for the teacher.';
      comment.focus();
      return;
    }
    save.disabled = true;
    save.textContent = 'Saving…';
    fetch(root.getAttribute('data-review-url'), {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ decision: decision, comment: text, version: root.getAttribute('data-version') }),
    }).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (d) {
        if (!r.ok || !d || d.success === false) throw new Error((d && (d.error || d.message)) || 'That didn’t save. Try again.');
        return d;
      });
    }).then(function () {
      done.textContent = 'Saved. The teacher has been told.';
      try { window.parent.postMessage({ lessonNoteReviewed: Number(root.getAttribute('data-note-id')) }, window.location.origin); } catch (_e) { /* opened on its own */ }
      setTimeout(function () { window.location.reload(); }, 700);
    }).catch(function (err) {
      error.textContent = err.message;
      save.disabled = false;
      save.textContent = 'Save review';
    });
  });
})();
