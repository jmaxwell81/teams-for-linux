"use strict";

const crypto = require("node:crypto");
const fsp = require("node:fs/promises");
const path = require("node:path");

// Wayland ignores the position a client asks for, so the picker window is moved by the compositor's own tools.
// KDE (KWin) gets a small script loaded over D-Bus; Hyprland gets hyprctl. Anything else, or any failure, leaves the
// compositor's placement alone: placement is a convenience, the capture never depends on it.

const PICKER_TITLE = "Teams II screenshot picker";
const TOOL_TIMEOUT_MS = 4000;
const SCRIPT_NAME_PREFIX = "teams-ii-picker-";

/**
 * The KWin script (KWin 6 API: workspace.windowList(), window.pid / caption / output / fullScreen, workspace.screens,
 * workspace.sendClientToScreen). It touches only the window whose caption AND pid match; the values are embedded with
 * JSON.stringify of numbers and fixed strings, never of anything the user typed.
 */
function kwinScript({ caption, pid, name, geometry, centre = false }) {
  const want = JSON.stringify({ caption: String(caption), pid: Number(pid) || 0, name: String(name ?? ""), x: Math.round(geometry.x), y: Math.round(geometry.y), width: Math.round(geometry.width), height: Math.round(geometry.height), centre: Boolean(centre) });
  return `"use strict";
(function () {
  const want = ${want};
  const same = (o) => o.geometry.x === want.x && o.geometry.y === want.y;
  const outputs = workspace.screens;
  const target = outputs.find((o) => want.name && o.name === want.name) || outputs.find((o) => same(o) && o.geometry.width === want.width && o.geometry.height === want.height) || outputs.find(same);
  if (!target) { print("teams-ii picker: no output matches"); return; }
  for (const w of workspace.windowList()) {
    if (w.pid !== want.pid || w.caption !== want.caption) continue;
    if (want.centre) {
      // A window of its own size, centred on the output: never fullscreen.
      if (w.fullScreen) w.fullScreen = false;
      workspace.sendClientToScreen(w, target);
      const g = w.frameGeometry;
      const area = target.geometry;
      w.frameGeometry = { x: Math.round(area.x + (area.width - g.width) / 2), y: Math.round(area.y + (area.height - g.height) / 2), width: g.width, height: g.height };
      print("teams-ii picker: centred on " + target.name + " " + JSON.stringify(w.frameGeometry));
      continue;
    }
    if (w.output && w.output.name === target.name && w.fullScreen) continue;
    if (w.fullScreen) w.fullScreen = false;
    workspace.sendClientToScreen(w, target);
    w.fullScreen = true;
    print("teams-ii picker: on " + (w.output ? w.output.name : "?") + " " + JSON.stringify(w.frameGeometry));
  }
})();
`;
}

function run(execFile, cmd, args, timeout = TOOL_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, windowsHide: true }, (error, stdout) => {
      if (error) return reject(new Error(error.code === "ENOENT" ? `${cmd} is not installed` : error.killed ? `${cmd} timed out` : `${cmd} failed`));
      resolve(String(stdout ?? ""));
    });
  });
}

/** Move the picker window with a KWin script. Always unloads the script and deletes the file. */
async function moveWithKwin({ execFile, tmpDir, caption = PICKER_TITLE, pid = process.pid, display, centre = false }) {
  const name = `${SCRIPT_NAME_PREFIX}${crypto.randomBytes(6).toString("hex")}`;
  const file = path.join(tmpDir, `${name}.js`);
  await fsp.mkdir(tmpDir, { recursive: true, mode: 0o700 });
  await fsp.writeFile(file, kwinScript({ caption, pid, name: display.label, geometry: display.bounds, centre }), { mode: 0o600 });
  let loaded = false;
  try {
    const id = (await run(execFile, "qdbus6", ["org.kde.KWin", "/Scripting", "loadScript", file, name])).trim();
    if (!/^\d+$/.test(id)) throw new Error("KWin refused the script");
    loaded = true;
    await run(execFile, "qdbus6", ["org.kde.KWin", `/Scripting/Script${id}`, "run"]);
  } finally {
    if (loaded) await run(execFile, "qdbus6", ["org.kde.KWin", "/Scripting", "unloadScript", name]).catch(() => {});
    await fsp.rm(file, { force: true }).catch(() => {});
  }
}

/** Move the picker window with hyprctl (find it by title and pid, then place it at the display's origin). */
async function moveWithHyprland({ execFile, caption = PICKER_TITLE, pid = process.pid, display, centre = false }) {
  const clients = JSON.parse(await run(execFile, "hyprctl", ["-j", "clients"]));
  const client = clients.find((c) => c.pid === pid && c.title === caption);
  if (!client || !/^0x[0-9a-f]+$/i.test(String(client.address))) throw new Error("the picker window was not found");
  const b = display.bounds;
  const at = `address:${client.address}`;
  if (centre) {
    // A floating window of its own size, centred on the monitor.
    const [w, h] = Array.isArray(client.size) ? client.size : [0, 0];
    if (client.floating === false) await run(execFile, "hyprctl", ["dispatch", "togglefloating", at]);
    await run(execFile, "hyprctl", ["dispatch", "movewindowpixel", `exact ${Math.round(b.x + (b.width - w) / 2)} ${Math.round(b.y + (b.height - h) / 2)},${at}`]);
    return;
  }
  await run(execFile, "hyprctl", ["dispatch", "movewindowpixel", `exact ${Math.round(b.x)} ${Math.round(b.y)},${at}`]);
}

/** Which compositor tool applies: "kwin", "hyprland" or null. Only on Wayland. */
function chooseMover({ platform, env = {} }) {
  if (platform !== "linux" || !(env.XDG_SESSION_TYPE === "wayland" || env.WAYLAND_DISPLAY)) return null;
  if (/kde/i.test(env.XDG_CURRENT_DESKTOP ?? "")) return "kwin";
  if (env.HYPRLAND_INSTANCE_SIGNATURE || /hyprland/i.test(env.XDG_CURRENT_DESKTOP ?? "")) return "hyprland";
  return null;
}

/** Try to put the picker window on `display`. Resolves true when a tool ran without error, false otherwise; never throws. */
async function movePicker({ platform = process.platform, env = process.env, execFile, tmpDir, display, pid, caption, centre = false }) {
  const mover = chooseMover({ platform, env });
  if (!mover) return false;
  try {
    if (mover === "kwin") await moveWithKwin({ execFile, tmpDir, display, pid, caption, centre });
    else await moveWithHyprland({ execFile, display, pid, caption, centre });
    return true;
  } catch (error) {
    console.warn(`[Recorder] Could not move the screenshot picker (${mover})`, { code: error.code });
    return false;
  }
}

module.exports = { PICKER_TITLE, kwinScript, moveWithKwin, moveWithHyprland, chooseMover, movePicker };
