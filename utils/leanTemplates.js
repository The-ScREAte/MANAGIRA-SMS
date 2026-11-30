// Templates are read with their indentation squeezed out, so no page carries blank space nobody sees.
//
// Every stretch of spaces/tabs/newlines that holds a line break, in the template's own text (never inside
// <% ... %>, never inside a literal <pre> or <textarea>), becomes ONE newline. A line break stays a line
// break, so every place that had whitespace between two things still has it (unlike EJS's own
// rmWhitespace, which also drops the whitespace at the start and end of a file, where an included
// partial meets its neighbours). Data printed by <%= %> is never touched. Done once per template
// (EJS compiles each file once), so it costs nothing per request.

// A literal <pre> or <textarea> keeps every character it was written with.
const KEEP = /(<(?:pre|textarea)\b(?:[^<>]|<%[\s\S]*?%>)*>[\s\S]*?<\/(?:pre|textarea)>)/gi;
const TAG = /(<%[\s\S]*?%>)/g;

function squeezeText(text) {
  return text.replace(/[ \t\r]*\n\s*/g, "\n");
}

function squeezeOutsideKept(part) {
  // Split on EJS tags: odd pieces are the tags themselves and stay exactly as written.
  return part.split(TAG).map((piece, i) => (i % 2 ? piece : squeezeText(piece))).join("");
}

// The start tag of a kept block is squeezed like any other markup; only what is inside it stays.
function keptBlock(block) {
  let end = 0;
  for (const m of block.matchAll(/<%[\s\S]*?%>|>/g)) { if (m[0] === ">") { end = m.index + 1; break; } }
  return squeezeOutsideKept(block.slice(0, end)) + block.slice(end);
}

function squeeze(source) {
  const pieces = source.split(KEEP); // [text, kept block, text, kept block, ..., text]
  let out = "";
  for (let i = 0; i < pieces.length; i++) out += i % 2 ? keptBlock(pieces[i]) : squeezeOutsideKept(pieces[i]);
  return out;
}

function install(ejs) {
  if (ejs.__leanTemplates) return;
  const original = ejs.fileLoader;
  ejs.fileLoader = function leanFileLoader(file) {
    const raw = original(file);
    if (!/\.ejs$/i.test(String(file))) return raw;
    return squeeze(Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw));
  };
  ejs.__leanTemplates = true;
}

module.exports = { install, squeeze };
