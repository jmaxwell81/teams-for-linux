const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { collectShots, buildShotsZip } = require("../../app/plugins/recorder/shotsExport");
const { readZip } = require("../../app/plugins/zip");

test("export drops byte-identical shots and refuses paths outside the folder", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shots-"));
	fs.writeFileSync(path.join(dir, "a.jpg"), "one");
	fs.writeFileSync(path.join(dir, "b.jpg"), "one");
	fs.writeFileSync(path.join(dir, "c.jpg"), "two");
	const shots = [{ file: "a.jpg" }, { file: "b.jpg" }, { file: "c.jpg" }, { file: "../etc/passwd" }, { file: "missing.jpg" }];
	assert.deepStrictEqual(collectShots(dir, shots).map((f) => f.name), ["a.jpg", "c.jpg"]);
	const { count, zip } = buildShotsZip(dir, shots);
	assert.strictEqual(count, 2);
	assert.deepStrictEqual(readZip(zip).map((e) => e.name), ["a.jpg", "c.jpg"]);
	assert.strictEqual(buildShotsZip(dir, []).zip, null);
});
