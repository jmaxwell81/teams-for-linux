const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { removeShotFromFinishedRecording } = require("../../app/plugins/recorder/snap/store");

test("removes a screenshot from a finished recording: row, meta.shots entry and file", () => {
  const save = fs.mkdtempSync(path.join(os.tmpdir(), "rmfin-"));
  const folder = path.join(save, "rec");
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "manual-0001.png"), "x");
  const transcript = [
    { uid: "a1", source: "caption", author: "Ann", text: "hi", elapsed: "00:01", timestamp: 1000 },
    { uid: "s1", source: "shot", author: "Screenshot", text: "", elapsed: "00:02", timestamp: 2000, images: [{ file: "manual-0001.png" }] },
  ];
  fs.writeFileSync(path.join(folder, "meta.json"), JSON.stringify({ title: "T", state: "complete", startTime: 0, shots: [{ file: "manual-0001.png" }], transcript }));
  const res = removeShotFromFinishedRecording({ folder, saveDir: save, uid: "s1" });
  assert.equal(res.ok, true);
  assert.equal(res.transcript.length, 1);
  assert.equal(fs.existsSync(path.join(folder, "manual-0001.png")), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(folder, "meta.json"), "utf8")).shots.length, 0);
  assert.equal(removeShotFromFinishedRecording({ folder, saveDir: save, uid: "a1" }).ok, false); // only screenshots
  assert.equal(removeShotFromFinishedRecording({ folder: os.tmpdir(), saveDir: save, uid: "s1" }).ok, false);
  fs.rmSync(save, { recursive: true, force: true });
});
