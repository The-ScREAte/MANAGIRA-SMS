"use strict";

// The picture resizer, loaded on first use and tuned for a small server: sharp (libvips) keeps its
// own cache and a thread per core outside JavaScript's memory (by default up to 50 MB), which the
// memory watchdog can't see or free. Pictures here are small and one at a time is quick.
// Use require("./sharp")() (or .load()) in place of require("sharp").
const CACHE = { memory: 16, files: 0, items: 50 };
let sharp = null;

function load() {
  if (sharp) return sharp;
  sharp = require("sharp");
  try {
    sharp.cache(CACHE);
    sharp.concurrency(1);
  } catch (_) {}
  return sharp;
}

// Empties sharp's cache (under memory pressure); nothing if it was never loaded.
function release() {
  if (!sharp) return;
  try {
    sharp.cache(false);
    sharp.cache(CACHE);
  } catch (_) {}
}

module.exports = (...args) => load()(...args);
module.exports.load = load;
module.exports.release = release;
