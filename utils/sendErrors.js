// What a school sees when a text, WhatsApp or email didn't go: one short, calm sentence, never a variable name, a
// technical word or a provider's raw answer. Used when a failure is recorded and again when old records are read
// (older failures were saved with the raw words).

const NOT_AVAILABLE = "Texting isn't available right now. Please contact Managira support.";
const GENERIC = "This message couldn't be sent.";
const LEAKY = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:KEY|SECRET|TOKEN)\b|process\.env|openssl|decrypt|encryption|integration keys isn't available|saved key can't be read|ECONN|ENOTFOUND|\bat\s+\S+\s*\(/i;

function plainSendError(raw) {
  const text = String(raw == null ? "" : raw).trim();
  if (!text) return GENERIC;
  const stripped = text.replace(/^Not sent\.\s*/i, "").trim();
  if (LEAKY.test(stripped)) return NOT_AVAILABLE;
  // "<Provider> couldn't send this text: <their words>": keep ours, drop theirs.
  const provider = stripped.match(/^(.{2,40}? couldn't send this text)\s*:/i);
  if (provider) return `${provider[1]}.`;
  if (stripped.length > 140 || /[`{}\[\]<]/.test(stripped)) return GENERIC;
  return stripped;
}

module.exports = { plainSendError, NOT_AVAILABLE, GENERIC };
