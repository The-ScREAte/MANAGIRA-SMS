/* One student's posts and replies in a graded discussion, drawn the same way in the marking screen and in the gradebook's pop-up
   (public/js/discussionGrading.js, public/js/gradebookFlow.js). `data` is what GET /common/discussions/:id/grading/student/:studentId.json
   answers: { student, posts }. Everything a student wrote goes in with textContent, never as markup. */
(function () {
  'use strict';
  if (window.ManagiraDiscussionContribution) return;
  var fmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: window.ManagiraTime ? window.ManagiraTime.zone() : undefined });
  function h(tag, attrs, kids) {
    var node = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === false || v === null || v === undefined) return;
      if (k === 'class') node.className = v; else if (k === 'text') node.textContent = v; else node.setAttribute(k, v === true ? '' : v);
    });
    [].concat(kids || []).forEach(function (kid) { if (kid === null || kid === undefined || kid === false) return; node.appendChild(typeof kid === 'string' ? document.createTextNode(kid) : kid); });
    return node;
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }

  // The student's posts, each reply with the post it answers, when it was written, its files by name, and why a post doesn't count.
  function render(host, data) {
    var st = data.student;
    host.textContent = '';
    if (!data.posts.length) host.appendChild(h('p', { class: 'dg-empty', text: st.name + ' hasn’t posted yet.' }));
    data.posts.forEach(function (p) {
      var off = !p.counts;
      var kind = p.counts === 'post' ? 'Original post' : (p.counts === 'reply' ? 'Reply' : (p.replyTo ? 'Reply' : 'Post'));
      var head = h('div', { class: 'dg-post__head' }, [
        h('span', { class: 'dg-chip' + (p.counts ? ' dg-chip--graded' : ' dg-chip--warn'), text: p.counts ? kind + ' · counts' : kind }),
        h('time', { datetime: p.at, text: fmt.format(new Date(p.at)) }),
        p.why ? h('span', { text: p.why }) : null
      ]);
      var card = h('article', { class: 'dg-post' + (off ? ' is-off' : ''), 'data-post': p.id }, [head]);
      if (p.replyTo) card.appendChild(h('blockquote', { class: 'dg-quote' }, [h('strong', { text: 'Replying to ' + p.replyTo.author + (p.replyTo.hidden ? ' (hidden post)' : '') }), h('span', { text: p.replyTo.text || 'A file' })]));
      if (p.body) card.appendChild(h('div', { class: 'dg-post__body', text: p.body }));
      var names = p.fileNames && p.fileNames.length ? p.fileNames : [];
      if (names.length) card.appendChild(h('p', { class: 'dg-post__files', text: plural(names.length, 'file') + ': ' + names.join(', ') }));
      else if (p.files) card.appendChild(h('p', { class: 'dg-post__files', text: plural(p.files, 'file') }));
      host.appendChild(card);
    });
  }
  window.ManagiraDiscussionContribution = { render: render, plural: plural };
})();
