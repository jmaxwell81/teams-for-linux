"use strict";

// On Wayland Electron cannot read the pointer (screen.getCursorScreenPoint() answers 0,0, the far-left monitor). KDE Plasma
// can say where it is: a one-line KWin script reads workspace.cursorPos and calls back a D-Bus name the helper below owns.
// Python with PyGObject does the D-Bus part (as in kwinShot.js). Any failure gives null and the caller falls back.

const TIMEOUT_MS = 3000; // above the helper's own worst case (500 + 500 + 800 ms), so its cleanup always runs

const HELPER = `
import os, tempfile
from gi.repository import Gio, GLib
loop = GLib.MainLoop()
result = {}
name = "org.teamsii.CursorProbe%d" % os.getpid()
xml = '<node><interface name="org.teamsii.Cursor"><method name="report"><arg type="i" name="x" direction="in"/><arg type="i" name="y" direction="in"/></method></interface></node>'
def on_call(conn, sender, path, iface, method, params, inv):
    result["p"] = params.unpack(); inv.return_value(None); loop.quit()
bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
bus.register_object("/cursor", Gio.DBusNodeInfo.new_for_xml(xml).interfaces[0], on_call, None, None)
Gio.bus_own_name_on_connection(bus, name, Gio.BusNameOwnerFlags.NONE, None, None)
js = 'callDBus("%s","/cursor","org.teamsii.Cursor","report",Math.round(workspace.cursorPos.x),Math.round(workspace.cursorPos.y));' % name
fd, path = tempfile.mkstemp(suffix=".js"); os.write(fd, js.encode()); os.close(fd)
sid = "teamsii-cursor-%d" % os.getpid()
call = lambda m, args=None: bus.call_sync("org.kde.KWin", "/Scripting", "org.kde.kwin.Scripting", m, args, None, Gio.DBusCallFlags.NONE, 500, None)
try:
    call("loadScript", GLib.Variant("(ss)", (path, sid)))
    GLib.timeout_add(800, loop.quit)
    call("start")
    loop.run()
finally:
    try: call("unloadScript", GLib.Variant("(s)", (sid,)))
    except Exception: pass
    os.unlink(path)
print("%d %d" % result["p"] if "p" in result else "none")
`;

/** True on a KDE Wayland session, the only place the helper applies. */
function applies({ platform = process.platform, env = process.env } = {}) {
  return platform === "linux" && String(env.XDG_SESSION_TYPE).toLowerCase() === "wayland" && /kde/i.test(String(env.XDG_CURRENT_DESKTOP));
}

/** The pointer in layout (DIP) coordinates, or null when it cannot be read. Never throws. */
function kwinCursorPoint({ execFile, platform, env } = {}) {
  if (!applies({ platform, env })) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile("python3", ["-c", HELPER], { timeout: TIMEOUT_MS, windowsHide: true }, (error, stdout) => {
      const m = !error && /^(-?\d+) (-?\d+)\s*$/.exec(String(stdout ?? ""));
      resolve(m ? { x: Number(m[1]), y: Number(m[2]) } : null);
    });
  });
}

module.exports = { kwinCursorPoint, applies };
