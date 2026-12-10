"use strict";

const crypto = require("node:crypto");
const fsp = require("node:fs/promises");
const path = require("node:path");

const GRAB_TIMEOUT_MS = 10000;
const EXPLICIT = new Set(["grim", "spectacle", "kwin", "electron"]);

function isWayland(env) {
  return env.XDG_SESSION_TYPE === "wayland" || Boolean(env.WAYLAND_DISPLAY);
}

/**
 * The full-screen grab tools to try, in order. "auto": Wayland tries grim (wlroots compositors) and, on KDE, KWin's own
 * ScreenShot2 (native pixels of one monitor), then spectacle (KWin has no wlr-screencopy, so grim goes last there), then Electron's desktopCapturer (a portal prompt); X11 tries
 * ImageMagick `import` then Electron; Windows and macOS use Electron. A named backend is the only one tried.
 */
function chooseBackends({ platform, env = {}, setting = "auto" }) {
  if (EXPLICIT.has(setting)) return [setting];
  if (platform !== "linux") return ["electron"];
  if (!isWayland(env)) return ["import", "electron"];
  return /kde/i.test(env.XDG_CURRENT_DESKTOP ?? "") ? ["kwin", "spectacle", "grim", "electron"] : ["grim", "spectacle", "electron"];
}

/** The command line (no shell) that writes a PNG of the display to `out`, or null for a backend with no command. */
function commandFor(name, { out, bounds, wholeDesktop = false }) {
  const b = bounds ?? { x: 0, y: 0, width: 1, height: 1 };
  const int = (n) => Math.round(Number(n) || 0);
  switch (name) {
    // grim takes layout (logical) coordinates; the display under the cursor is cut out of the whole desktop.
    case "grim": return { cmd: "grim", args: ["-g", `${int(b.x)},${int(b.y)} ${int(b.width)}x${int(b.height)}`, "-t", "png", out] };
    // -m is the monitor holding the cursor, -f every monitor (the caller cuts one out); -b -n: no window, no notification.
    case "spectacle": return { cmd: "spectacle", args: ["-b", "-n", wholeDesktop ? "-f" : "-m", "-o", out] };
    case "import": return { cmd: "import", args: ["-window", "root", out] };
    default: return null;
  }
}

function run(execFile, cmd, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true }, (error) => {
      if (!error) return resolve();
      reject(new Error(error.code === "ENOENT" ? `${cmd} is not installed` : error.killed ? `${cmd} timed out` : `${cmd} failed`));
    });
  });
}

/** Run one command-line backend and return the PNG bytes; the temp file is always removed. */
async function grabWithTool(name, { execFile, tmpDir, bounds, wholeDesktop = false, timeoutMs = GRAB_TIMEOUT_MS }) {
  const out = path.join(tmpDir, `grab-${crypto.randomUUID()}.png`);
  const spec = commandFor(name, { out, bounds, wholeDesktop });
  if (!spec) throw new Error(`${name} has no command`);
  try {
    await run(execFile, spec.cmd, spec.args, timeoutMs);
    const buf = await fsp.readFile(out);
    if (buf.length === 0) throw new Error(`${spec.cmd} wrote an empty file`);
    return buf;
  } finally {
    await fsp.rm(out, { force: true }).catch(() => {});
  }
}

/** Try each backend in turn with `grabOne(name)`; the error lists why each failed. */
async function grabFirst(names, grabOne) {
  const errors = [];
  for (const name of names) {
    try {
      return { backend: name, png: await grabOne(name) };
    } catch (error) {
      errors.push(`${name}: ${error.message}`);
    }
  }
  throw new Error(`Could not capture the screen (${errors.join("; ")})`);
}

module.exports = { isWayland, chooseBackends, commandFor, grabWithTool, grabFirst, GRAB_TIMEOUT_MS };
