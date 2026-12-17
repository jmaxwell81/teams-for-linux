"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { parseSearchRequest, recInsideSaveDir, registerSearchIpc } = require("../../app/plugins/recorder/viewerSearchIpc");

describe("viewer search request validation", () => {
  let tmp;
  let saveDir;
  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vsipc-"));
    saveDir = path.join(tmp, "rec");
    fs.mkdirSync(path.join(saveDir, "2026-12-07 Standup"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "outside"));
    fs.symlinkSync(path.join(tmp, "outside"), path.join(saveDir, "escape"));
  });
  after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("accepts a normal request and bounds k", () => {
    const r = parseSearchRequest({ query: "  budget plans ", k: 500, kinds: ["summary", "action", "summary"], rec: "2026-12-07 Standup" }, saveDir);
    assert.deepEqual(r, { ok: true, query: "budget plans", opts: { k: 50, kinds: ["summary", "action"], rec: "2026-12-07 Standup" } });
    assert.equal(parseSearchRequest({ query: "ab", k: 0 }, saveDir).opts.k, 1);
    assert.equal(parseSearchRequest({ query: "ab", k: "7" }, saveDir).opts.k, 20); // not an integer: the default
  });
  it("refuses bad queries", () => {
    for (const q of [undefined, 5, "", "a", " a ", "x".repeat(301), {}, ["abc"]]) assert.equal(parseSearchRequest({ query: q }, saveDir).ok, false);
    assert.equal(parseSearchRequest({ query: "x".repeat(300) }, saveDir).ok, true);
    assert.equal(parseSearchRequest(null, saveDir).ok, false);
    assert.equal(parseSearchRequest("query", saveDir).ok, false);
  });
  it("refuses kinds outside the allowlist", () => {
    for (const kinds of [["secret"], "summary", [1], ["summary", "__proto__"], Array(20).fill("summary")]) assert.equal(parseSearchRequest({ query: "abc", kinds }, saveDir).ok, false);
    assert.equal(parseSearchRequest({ query: "abc", kinds: [] }, saveDir).opts.kinds, undefined);
  });
  it("refuses recordings that are paths, missing, or links out of the save folder", () => {
    for (const rec of ["../outside", "/etc", "a/b", "..", ".", "escape", "nothere", 5, {}, "2026-12-07 Standup/..", "x\0y"]) assert.equal(parseSearchRequest({ query: "abc", rec }, saveDir).ok, false, String(rec));
    assert.equal(recInsideSaveDir(saveDir, "2026-12-07 Standup"), true);
    assert.equal(recInsideSaveDir(saveDir, "escape"), false);
  });

  it("registers the three channels, ignores other senders and builds hit paths itself", async () => {
    const handlers = new Map();
    const ipc = { handle: (ch, fn) => handlers.set(ch, fn) };
    let asked;
    const search = {
      semanticSearch: async (q, o) => ((asked = [q, o]), { ok: true, hits: [{ rec: "2026-12-07 Standup", title: "S", kind: "summary", row: 0, startMs: 0, ts: 1, text: "x".repeat(900), score: 0.5 }, { rec: "../evil", title: "E", kind: "notes", row: 0, text: "no", score: 0.4 }] }),
      status: () => ({ mode: "local" }),
      trigger() {},
      rebuild: async () => ({ mode: "local", building: true }),
    };
    registerSearchIpc({ ipc, fromViewer: (e) => e.ok === true, getSaveDir: () => saveDir, search });
    assert.deepEqual([...handlers.keys()].sort(), ["plugin:recorder:local-viewer-index-rebuild", "plugin:recorder:local-viewer-index-status", "plugin:recorder:local-viewer-semantic-search"]);
    const find = handlers.get("plugin:recorder:local-viewer-semantic-search");
    assert.deepEqual(await find({ ok: false }, { query: "budget" }), { ok: false, reason: "off" });
    assert.equal(asked, undefined);
    assert.deepEqual(await find({ ok: true }, { query: "x" }), { ok: false, reason: "bad-request" });
    const res = await find({ ok: true }, { query: "budget" });
    assert.equal(res.hits.length, 1); // the hit outside the save folder is dropped
    assert.equal(res.hits[0].dir, path.join(saveDir, "2026-12-07 Standup"));
    assert.equal(res.hits[0].text.length, 600);
    assert.equal((await handlers.get("plugin:recorder:local-viewer-index-status")({ ok: true })).mode, "local");
    assert.equal((await handlers.get("plugin:recorder:local-viewer-index-rebuild")({ ok: false })).mode, "off");
  });
});

describe("viewer page wiring", () => {
  const dir = path.join(__dirname, "../../app/plugins/recorder/viewer");
  it("loads meaning.js before library.js and builds results with textContent only", () => {
    const html = fs.readFileSync(path.join(dir, "viewer.html"), "utf8");
    assert.ok(html.indexOf("meaning.js") > 0 && html.indexOf("meaning.js") < html.indexOf("library.js"));
    assert.ok(html.includes('id="btn-rebuild"') && html.includes('id="mode-meaning"'));
    for (const f of ["meaning.js", "library.js"]) assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML/.test(fs.readFileSync(path.join(dir, f), "utf8")), f);
  });
});
