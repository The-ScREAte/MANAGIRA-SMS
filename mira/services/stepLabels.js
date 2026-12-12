// The words people read while Mira works: one map, used by a chat turn (orchestrator.js) and by
// background tasks (tasks.js), so the same stage is always called the same thing. Plain and
// professional; no tool names, no jargon.
const LABELS = Object.freeze({
  understand: "Understanding your request",
  understood: "Understood your request",
  lookUp: (area) => (area ? `Looking up ${area}` : "Looking things up"),
  prepare: "Preparing the preview",
  prepared: "Prepared the preview",
  compose: "Composing the answer",
  composed: "Composed the answer",
  rebuilt: "Rebuilt the answer from verified school records",
  check: "Verifying against your school's records",
  checked: "Verified against your school's records",
  records: "Showed the school's records instead of an answer that couldn't be confirmed",
  task: (title) => `Task update: ${title}`,
});

function label(key, ...args) {
  const entry = LABELS[key];
  return typeof entry === "function" ? entry(...args) : entry;
}

module.exports = { LABELS, label };
