// The shape of a reply, enforced in code (runs just before replyClean.js, after the accuracy checks).
// It only ever takes words away and never adds a fact:
//
//  - Markdown headings ("## Summary") become plain bold lines: a chat reply isn't a document.
//  - Closing filler goes: "Let me know if you need anything else", "Feel free to ask", "Hope this helps",
//    "I'm here to help". A closing line that offers a specific next step stays.
//  - A leading "Done" / "All done" goes unless a change was confirmed AND read back this turn
//    (`changeConfirmed`): nothing is called done that the records didn't show.
const FILLER_SENTENCE = new RegExp(
  String.raw`^\s*(?:` +
  [
    String.raw`(?:please\s+)?let me know if (?:you(?:'d| would)? (?:like|need|want)|there(?:'s| is)|anything)[^.!?\n]*`,
    String.raw`(?:please\s+)?feel free to (?:ask|reach out|let me know)[^.!?\n]*`,
    String.raw`(?:i )?hope (?:this|that|it) helps[^.!?\n]*`,
    String.raw`(?:i'm|i am) (?:always )?(?:here|happy|glad) to help[^.!?\n]*`,
    String.raw`is there anything else (?:i can|you(?:'d| would)?)[^.!?\n]*`,
    String.raw`don't hesitate to (?:ask|reach out)[^.!?\n]*`,
    String.raw`let me know (?:if|how|what) (?:else|i can)[^.!?\n]*`,
  ].join("|") +
  String.raw`)[.!?]*\s*$`,
  "i"
);
// "Done." "Done!" "**Done** -" "All done:" - a status word standing alone, not "Done with the term".
const LEADING_DONE = /^\s*(?:\*\*)?(?:all\s+)?done(?:[.!:]\*{0,2}|\*\*(?:\s*[-–—])?|\s*[-–—])\s*/i;

function shapeReply(text, { changeConfirmed = false } = {}) {
  let out = String(text || "");
  if (!out.trim()) return out;
  // Headings -> bold lines (keeps the words, drops the document feel).
  out = out.replace(/^[ \t]{0,3}#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/gm, (_, heading) => `**${heading.replace(/\*\*/g, "")}**`);
  // A leading "Done" nobody confirmed.
  if (!changeConfirmed && LEADING_DONE.test(out)) {
    const rest = out.replace(LEADING_DONE, "").replace(/^\s+/, "");
    if (rest) out = rest.charAt(0).toUpperCase() + rest.slice(1);
  }
  // Closing filler: whole trailing lines or the last sentence of the last line, repeatedly.
  for (;;) {
    const lines = out.replace(/\s+$/, "").split("\n");
    const last = lines[lines.length - 1];
    if (FILLER_SENTENCE.test(last)) {
      lines.pop();
      out = lines.join("\n");
      continue;
    }
    // The last sentence of a longer line.
    const parts = last.split(/(?<=[.!?])\s+/);
    if (parts.length > 1 && FILLER_SENTENCE.test(parts[parts.length - 1])) {
      parts.pop();
      lines[lines.length - 1] = parts.join(" ");
      out = lines.join("\n");
      continue;
    }
    break;
  }
  return out.replace(/\s+$/, "").replace(/\n{3,}/g, "\n\n");
}

module.exports = { shapeReply };
