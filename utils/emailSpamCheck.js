// A small spam-signal checker for rendered emails (no network, nothing sent). Used by tests and
// by the local render script: it lists what a mail filter would dislike. Zero flags is the goal.
const { htmlToPlainText } = require("./emailLayout");

const SPAM_WORDS = /\b(free|urgent|act now|click here|limited time|winner|guarantee[d]?|congratulations|risk[- ]free|100%|cash bonus|no obligation|buy now|order now|final notice|act immediately)\b/i;
const ALLOWED_HOSTS = [/(^|\.)managira\.com$/i, /(^|\.)stripe\.com$/i];

function hostOf(url) {
  try { return new URL(url).hostname; } catch (_) { return ""; }
}

function check({ subject = "", html = "", text = "", allowHosts = [] } = {}) {
  const flags = [];
  const plain = text || htmlToPlainText(html);
  if (SPAM_WORDS.test(subject)) flags.push("spam word in subject");
  if (/[\[\]]|!|\p{Extended_Pictographic}/u.test(subject)) flags.push("brackets, exclamation or emoji in subject");
  if (/action required/i.test(subject)) flags.push("'Action required' in subject");
  const subjLetters = subject.replace(/[^A-Za-z]/g, "");
  if (subjLetters.length > 6 && subjLetters === subjLetters.toUpperCase()) flags.push("subject in capitals");
  const visible = plain.replace(/\s+/g, " ");
  if (SPAM_WORDS.test(visible)) flags.push("spam word in body");
  const letters = visible.replace(/[^A-Za-z]/g, "");
  const caps = letters.replace(/[^A-Z]/g, "").length;
  if (letters.length > 40 && caps / letters.length > 0.25) flags.push("too many capitals");
  if ((visible.match(/!/g) || []).length > 1) flags.push("more than one exclamation mark");
  if (!text && !html) flags.push("empty");
  if (html && !plain.trim()) flags.push("no text part");
  const links = [...html.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)].map((m) => ({ href: m[1].replace(/&amp;/g, "&"), label: m[2].replace(/<[^>]+>/g, "").trim() }));
  for (const link of links) {
    if (/^mailto:/i.test(link.href)) continue;
    if (!/^https:\/\//i.test(link.href)) { flags.push(`link not https: ${link.href.slice(0, 40)}`); continue; }
    const host = hostOf(link.href);
    const ok = ALLOWED_HOSTS.some((re) => re.test(host)) || allowHosts.some((re) => re.test(host));
    if (!ok) flags.push(`link to another domain: ${host}`);
    if (/^https?:\/\//i.test(link.label) && hostOf(link.label) !== host) flags.push(`link text shows ${hostOf(link.label)} but goes to ${host}`);
    if (/bit\.ly|tinyurl|t\.co\/|goo\.gl|ow\.ly/i.test(link.href)) flags.push("link shortener");
  }
  const buttons = (html.match(/padding:12px 24px/g) || []).length;
  if (buttons > 1) flags.push("more than one button");
  if (/display:\s*none/i.test(html.replace(/<!--preheader-->[\s\S]*?<!--\/preheader-->/, ""))) flags.push("hidden text outside the preheader");
  if ((html.match(/<img\b/gi) || []).length > 2) flags.push("many images");
  if (html && !/<img\b[^>]*alt="[^"]+"/i.test(html) && /<img\b/i.test(html)) flags.push("image without alt text");
  if (html.length > 40000) flags.push("html over 40 KB");
  const textLinks = (plain.match(/https?:\/\//g) || []).length;
  if (textLinks > 6) flags.push("many links");
  return flags;
}

module.exports = { check, SPAM_WORDS, ALLOWED_HOSTS };
