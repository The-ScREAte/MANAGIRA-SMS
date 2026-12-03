// The page of a form that lives on a school's website (views/common/publicForm.ejs). Sends the
// answers with fetch; the proof that a person is sending (humanCheck.js) goes with them. Messages
// are drawn with textContent only.
(function () {
  var form = document.getElementById('publicForm');
  if (!form) return;
  var status = document.getElementById('pfStatus');
  function say(text, kind) { status.textContent = text; status.className = 'pf-status' + (kind ? ' is-' + kind : ''); }
  form.addEventListener('submit', function (event) {
    event.preventDefault();
    var button = form.querySelector('[type=submit]');
    var label = button.textContent;
    var proof = form.querySelector('input[name=human_proof]');
    if (!proof || !proof.value) return; // humanCheck sends it again once the check is done
    button.disabled = true; button.textContent = 'Sending…'; say('', '');
    var body = new URLSearchParams(new FormData(form));
    fetch(form.action, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: body, credentials: 'same-origin' })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        if (res.ok) {
          var card = form.parentNode;
          form.remove();
          var done = document.createElement('div'); done.className = 'pf-done';
          var h = document.createElement('h2'); h.textContent = 'Thank you';
          var p = document.createElement('p'); p.className = 'pf-note'; p.textContent = res.j.message || 'Your answers have been sent to the school.';
          done.appendChild(h); done.appendChild(p); card.appendChild(done);
        } else {
          say(res.j.message || 'We could not send that. Please try again.', 'error');
          if (window.ManagiraHuman) window.ManagiraHuman.renew(form);
        }
      })
      .catch(function () { say('We could not send that. Check your connection and try again.', 'error'); if (window.ManagiraHuman) window.ManagiraHuman.renew(form); })
      .then(function () { if (document.body.contains(button)) { button.disabled = false; button.textContent = label; } });
  });
})();
