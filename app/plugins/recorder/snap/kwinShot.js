"use strict";

const crypto = require("node:crypto");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { matchOutput } = require("./displays");

// KDE Plasma 6 (KWin) can hand over ONE output at its native pixel size through D-Bus (org.kde.KWin.ScreenShot2 CaptureScreen),
// unlike `spectacle -f`, which returns every monitor scaled to one density. D-Bus file-descriptor passing is not available to
// Node, so a short Python script (python3 + PyGObject, both normally present on Plasma) makes the call and writes a lossless PNG.
// Any failure (no python3, no PyGObject, the interface refusing this app) rejects and the next backend is tried.

const TIMEOUT_MS = 15000;

// argv: output name, PNG path. Format 16 is QImage::Format_RGBX8888 (R, G, B, unused byte per pixel).
const HELPER = `
import os, struct, sys, threading, zlib
from gi.repository import Gio, GLib
name, out = sys.argv[1], sys.argv[2]
r, w = os.pipe()
chunks = []
def drain():
    with os.fdopen(r, "rb") as f:
        while True:
            b = f.read(1 << 20)
            if not b: break
            chunks.append(b)
t = threading.Thread(target=drain); t.start()
fds = Gio.UnixFDList.new(); fds.append(w); os.close(w)
bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
res = bus.call_with_unix_fd_list_sync("org.kde.KWin", "/org/kde/KWin/ScreenShot2", "org.kde.KWin.ScreenShot2", "CaptureScreen",
    GLib.Variant("(sa{sv}h)", (name, {"native-resolution": GLib.Variant("b", True)}, 0)), None, Gio.DBusCallFlags.NONE, 10000, fds, None)[0][0]
fds = None  # the list holds the last write end; the reader sees EOF only once it is gone
t.join()
width, height, stride, fmt = int(res["width"]), int(res["height"]), int(res["stride"]), int(res["format"])
data = b"".join(chunks)
if res.get("type") != "raw" or fmt != 16 or len(data) < stride * height: sys.exit("unsupported ScreenShot2 reply")
rows = bytearray(height * (1 + width * 3))
for y in range(height):
    o = y * (1 + width * 3)
    row = data[y * stride : y * stride + width * 4]
    for c in range(3): rows[o + 1 + c : o + 1 + width * 3 : 3] = row[c::4]
def chunk(k, d): return struct.pack(">I", len(d)) + k + d + struct.pack(">I", zlib.crc32(k + d) & 0xFFFFFFFF)
png = b"\\x89PNG\\r\\n\\x1a\\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(bytes(rows), 1)) + chunk(b"IEND", b"")
with open(out, "wb") as f: f.write(png)
`;

function run(execFile, cmd, args, timeout) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 8 << 20 }, (error, stdout) => {
      if (error) return reject(new Error(error.code === "ENOENT" ? `${cmd} is not installed` : error.killed ? `${cmd} timed out` : `${cmd} failed`));
      resolve(String(stdout ?? ""));
    });
  });
}

/** PNG bytes of the output that is the display at `bounds`, at native resolution. */
async function grabKwinScreen({ execFile, tmpDir, bounds }) {
  const outputs = JSON.parse(await run(execFile, "kscreen-doctor", ["-j"], 4000)).outputs;
  const output = matchOutput(bounds, outputs);
  if (!output || !/^[\w.:-]{1,64}$/.test(String(output.name))) throw new Error("no KWin output matches this monitor");
  const out = path.join(tmpDir, `grab-${crypto.randomUUID()}.png`);
  try {
    await run(execFile, "python3", ["-c", HELPER, output.name, out], TIMEOUT_MS);
    const buf = await fsp.readFile(out);
    if (buf.length === 0) throw new Error("empty file");
    return buf;
  } finally {
    await fsp.rm(out, { force: true }).catch(() => {});
  }
}

module.exports = { grabKwinScreen, HELPER };
