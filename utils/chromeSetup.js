// Keeps the PDF browser (Chrome) available, so report cards, transcripts and merit sheets never depend on a
// deploy having left it behind. Chrome is downloaded by puppeteer when the app is installed, but a host can
// start the app without it (its download folder not carried over, a cleared cache, a new instance), and then
// every PDF fails with "the PDF maker isn't available".
//
//   present()        whether the browser file is there now
//   ensure()         makes sure it is there: one download at a time, shared by everyone waiting, never throws
//   checkSoon()      at start-up: if it is missing, fetch it in the background before anyone needs it
//   note(error)      remembers the real cause of the last PDF problem (shown to the team, never to a school)
//   status()         what the health page reports
//
// The download uses puppeteer's own command, so it lands exactly where puppeteer looks for it.

const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

const CLI = path.join(__dirname, "..", "node_modules", "puppeteer", "lib", "puppeteer", "node", "cli.js");
const INSTALL_TIMEOUT_MS = Number(process.env.CHROME_INSTALL_TIMEOUT_MS) || 4 * 60 * 1000;

let installing = null;
let lastInstall = null; // { at, ok, ms, message }
let lastProblem = null; // { at, message }

async function pathOf() {
  try {
    const mod = await import("puppeteer");
    const puppeteer = mod.default || mod;
    const where = await puppeteer.executablePath();
    return typeof where === "string" ? where : "";
  } catch (_) {
    return "";
  }
}

async function present() {
  const where = await pathOf();
  if (!where) return false;
  try {
    return fs.existsSync(where);
  } catch (_) {
    return false;
  }
}

function runInstall() {
  return new Promise((resolve) => {
    const started = Date.now();
    execFile(process.execPath, [CLI, "browsers", "install", "chrome"], { timeout: INSTALL_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, env: process.env }, (error, stdout, stderr) => {
      const ms = Date.now() - started;
      if (error) {
        const message = String((stderr || error.message || "")).trim().split("\n").slice(-3).join(" ").slice(0, 300);
        lastInstall = { at: new Date().toISOString(), ok: false, ms, message };
        console.error(`[chrome] Could not install Chrome (${ms} ms): ${message}`);
        resolve(false);
        return;
      }
      lastInstall = { at: new Date().toISOString(), ok: true, ms, message: String(stdout || "").trim().split("\n").pop().slice(0, 200) };
      console.log(`[chrome] Chrome is ready (${ms} ms).`);
      resolve(true);
    });
  });
}

// Everyone who needs Chrome while it is being fetched waits for the same download.
async function ensure() {
  if (await present()) return true;
  if (!installing) {
    console.warn("[chrome] The PDF browser is missing; downloading it now.");
    installing = runInstall().finally(() => { installing = null; });
  }
  await installing;
  return present();
}

// At start-up: only looks (one file check). A missing browser is fetched in the background, so the first send
// after a deploy doesn't wait for it.
function checkSoon() {
  const timer = setTimeout(() => {
    present()
      .then((ok) => { if (!ok) return ensure(); return null; })
      .catch((error) => console.error("[chrome] Start-up check failed:", error && error.message));
  }, 5000);
  if (typeof timer.unref === "function") timer.unref();
}

function note(error) {
  lastProblem = { at: new Date().toISOString(), message: String((error && (error.stack || error.message)) || error || "").split("\n").slice(0, 4).join(" | ").slice(0, 500) };
}

async function status() {
  return { present: await present(), installing: Boolean(installing), lastInstall, lastProblem };
}

module.exports = { present, ensure, checkSoon, note, status };
