const { test } = require("node:test");
const assert = require("node:assert");
const { kwinCursorPoint, applies } = require("../../app/plugins/recorder/snap/kwinCursor");

const kde = { XDG_SESSION_TYPE: "wayland", XDG_CURRENT_DESKTOP: "KDE" };

test("only applies on a KDE Wayland session", () => {
  assert.equal(applies({ platform: "linux", env: kde }), true);
  assert.equal(applies({ platform: "linux", env: { ...kde, XDG_SESSION_TYPE: "x11" } }), false);
  assert.equal(applies({ platform: "linux", env: { ...kde, XDG_CURRENT_DESKTOP: "Hyprland" } }), false);
  assert.equal(applies({ platform: "darwin", env: kde }), false);
});

test("reads the point the helper prints, and gives null on any failure", async () => {
  const ok = (_c, _a, _o, cb) => cb(null, "3318 390\n");
  assert.deepEqual(await kwinCursorPoint({ execFile: ok, platform: "linux", env: kde }), { x: 3318, y: 390 });
  const none = (_c, _a, _o, cb) => cb(null, "none\n");
  assert.equal(await kwinCursorPoint({ execFile: none, platform: "linux", env: kde }), null);
  const bad = (_c, _a, _o, cb) => cb(new Error("no python"), "");
  assert.equal(await kwinCursorPoint({ execFile: bad, platform: "linux", env: kde }), null);
  assert.equal(await kwinCursorPoint({ execFile: ok, platform: "linux", env: { ...kde, XDG_SESSION_TYPE: "x11" } }), null);
});
