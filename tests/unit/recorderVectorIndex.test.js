"use strict";

const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createVectorIndex, hybridMerge, isRecName, TopK } = require("../../app/plugins/recorder/vectorIndex");
const { createLocalEmbedder, embedLocalText, LOCAL_DIM } = require("../../app/plugins/recorder/vectorEmbedders");
const { chunkRecording, textHash, MAX_CHARS } = require("../../app/plugins/recorder/vectorChunker");

const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);

function counting(base = createLocalEmbedder(), id = base.id) {
  const e = { id, calls: 0, texts: 0, embed: async (texts, o) => ((e.calls++, (e.texts += texts.length)), base.embed(texts, o)) };
  return e;
}

function writeRec(saveDir, name, { title = name, rows = [], summary, notes, state = "complete", recordedAt = "2026-12-07T10:00:00Z", extra = {} } = {}) {
  const dir = path.join(saveDir, name);
  fs.mkdirSync(dir, { recursive: true });
  const startTime = Date.parse(recordedAt);
  const transcript = rows.map((r, i) => ({ id: String(i), timestamp: startTime + i * 1000, elapsed: "00:0" + i, author: r.author ?? "Ann", text: r.text, source: r.source ?? "caption", ...r.extra }));
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ version: 1, state, title, recordedAt, startTime, transcript, shots: [], ...extra }));
  if (summary !== undefined) fs.writeFileSync(path.join(dir, "summary.md"), summary);
  if (notes !== undefined) fs.writeFileSync(path.join(dir, "notes.md"), notes);
  return dir;
}

describe("local embedder", () => {
  it("is deterministic, 512 dims and L2-normalised", () => {
    const a = embedLocalText("The quarterly budget review");
    assert.equal(a.length, LOCAL_DIM);
    assert.deepEqual(embedLocalText("The quarterly budget review"), a);
    assert.ok(Math.abs(dot(a, a) - 1) < 1e-5);
  });
  it("puts typos and plurals closer than unrelated text", () => {
    const q = embedLocalText("quarterly budget meeting");
    const near = [embedLocalText("quarterly budgets meetings"), embedLocalText("qaurterly bugdet meeting")];
    const far = [embedLocalText("the dog ate my homework"), embedLocalText("renew the AWS account")];
    for (const n of near) for (const f of far) assert.ok(dot(q, n) > dot(q, f) + 0.2);
  });
  it("gives an empty text a zero vector that matches nothing", () => {
    const z = embedLocalText("   ");
    assert.equal(dot(z, z), 0);
  });
  it("is not semantic: a synonym is not close", () => {
    assert.ok(dot(embedLocalText("automobile"), embedLocalText("car")) < 0.2);
  });
  it("embeds through the provider interface", async () => {
    const e = createLocalEmbedder();
    const out = await e.embed(["one", "two"]);
    assert.equal(out.length, 2);
    assert.ok(out[0] instanceof Float32Array);
  });
});

describe("chunker", () => {
  const rows = Array.from({ length: 14 }, (_, i) => ({ author: "Ann", text: `This is row number ${i} about the migration plan` }));
  it("windows transcript rows by six with one row of overlap and records row and start", () => {
    const meta = { startTime: 1000, transcript: rows.map((r, i) => ({ ...r, timestamp: 1000 + i * 5000 })) };
    const t = chunkRecording({ meta }).filter((c) => c.kind === "transcript");
    assert.deepEqual(t.map((c) => c.row), [0, 5, 10]);
    assert.equal(t[1].startMs, 25000);
    assert.ok(t[0].text.includes("row number 5")); // overlap row
    assert.ok(t[1].text.includes("row number 5"));
  });
  it("tags chat archives as chat", () => {
    const meta = { kind: "chat", transcript: rows.slice(0, 3) };
    assert.ok(chunkRecording({ meta }).every((c) => c.kind === "chat"));
  });
  it("splits summary.md by section and gives each action item its own passage with owner and due", () => {
    const summary = "# T\n\n## Summary\n- We chose the vendor after a long discussion.\n\n## Decisions\n- Ship on Friday after the review.\n\n## Action Items\n- Ann: Send the contract (due: 12/9)\n- Bob: Book the room for review\n";
    const c = chunkRecording({ meta: { transcript: [] }, summary });
    assert.equal(c.filter((x) => x.kind === "summary").length, 2);
    const actions = c.filter((x) => x.kind === "action");
    assert.equal(actions.length, 2);
    assert.match(actions[0].text, /Ann/);
    assert.match(actions[0].text, /due 12\/9/);
    assert.ok(!c.some((x) => x.kind === "summary" && /contract/.test(x.text)));
  });
  it("groups notes paragraphs to about 800 characters", () => {
    const paras = ["a", "b", "c", "d"].map((x) => `${x} `.repeat(150) + "note");
    const c = chunkRecording({ meta: { transcript: [] }, notes: `# Notes\n\n${paras.join("\n\n")}` }).filter((x) => x.kind === "notes");
    assert.equal(c.length, 2);
  });
  it("indexes screenshot captions and OCR on shot rows, attached images and meta.shots", () => {
    const meta = {
      startTime: 0,
      transcript: [
        { source: "shot", text: "Whiteboard with the roadmap", ocr: "Q3 roadmap milestones", timestamp: 10 },
        { source: "caption", author: "A", text: "hello there everyone", timestamp: 20, images: [{ file: "manual-0001.png", caption: "slide about pricing tiers", ocr: "Pricing tiers table" }] },
      ],
      shots: [{ file: "s/1.jpg", timestamp: 15, ocr: "Terraform plan output text" }],
    };
    const shots = chunkRecording({ meta }).filter((x) => x.kind === "shot");
    assert.equal(shots.length, 3);
    assert.ok(shots.some((s) => /Q3 roadmap/.test(s.text) && s.row === 0));
    assert.ok(shots.some((s) => /Terraform/.test(s.text) && s.row === 1)); // nearest row at or after the shot
  });
  it("caps text, drops short and duplicate passages", () => {
    const long = "word ".repeat(2000);
    const meta = { transcript: [{ author: "A", text: long }, { author: "A", text: "ok" }] };
    const c = chunkRecording({ meta });
    assert.equal(c.length, 1);
    assert.ok(c[0].text.length <= MAX_CHARS);
    const dup = chunkRecording({ meta: { transcript: [] }, summary: "## A\n- the same point twice here\n\n## B\n- The same point twice here\n" });
    assert.equal(dup.filter((x) => x.kind === "summary").length, 2); // heading differs, text differs
    const same = chunkRecording({ meta: { transcript: [] }, notes: "a repeated note line here\n\na repeated note line here" });
    assert.equal(same.length, 1);
  });
  it("hashes ignoring case and spacing", () => {
    assert.equal(textHash("Hello  World"), textHash("hello world"));
  });
});

describe("TopK", () => {
  it("matches a brute-force sort", () => {
    for (const k of [1, 5, 17]) {
      const scores = Array.from({ length: 400 }, () => Math.random());
      const h = new TopK(k);
      scores.forEach((s, i) => h.push(Math.fround(s), i));
      const want = scores.map((s, i) => [Math.fround(s), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).slice(0, k);
      assert.deepEqual(h.sorted().map((x) => [x.score, x.item]), want);
    }
  });
});

describe("vector index", () => {
  let tmp;
  let saveDir;
  let dir;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vec-"));
    saveDir = path.join(tmp, "recordings");
    dir = path.join(tmp, "index");
    fs.mkdirSync(saveDir);
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const seed = () => {
    writeRec(saveDir, "2026-12-07_1000 Budget", { title: "Budget review", rows: [{ text: "We need to approve the quarterly budget today" }, { text: "The budget for infrastructure is too high" }], summary: "## Summary\n- The team reviewed the quarterly budget.\n\n## Action Items\n- Ann: Revise the infrastructure budget (due: Friday)\n", notes: "Remember to ask finance about budget codes" });
    writeRec(saveDir, "2026-12-08_1000 Dogs", { title: "Dog park", recordedAt: "2026-12-08T10:00:00Z", rows: [{ text: "The dog ran across the park chasing a ball" }, { text: "Puppies need long walks every morning" }] });
  };

  it("indexes, queries, restricts by kind, recording and date, and skips unchanged recordings", async () => {
    seed();
    const emb = counting();
    const ix = createVectorIndex({ dir, embedder: emb });
    const r1 = await ix.sync(saveDir);
    assert.equal(r1.indexed, 2);
    const used = emb.texts;
    const hits = await ix.query("quarterly budgets", { k: 5 });
    assert.equal(hits[0].rec.includes("Budget"), true);
    assert.ok(hits[0].score > hits.at(-1).score || hits.length === 1);
    assert.deepEqual(new Set((await ix.query("budget", { kinds: ["action"] })).map((h) => h.kind)), new Set(["action"]));
    const only = await ix.query("dog", { rec: "2026-12-08_1000 Dogs" });
    assert.ok(only.length > 0 && only.every((h) => h.rec === "2026-12-08_1000 Dogs"));
    assert.deepEqual(await ix.query("dog", { rec: "2026-12-07_1000 Budget", kinds: ["shot"] }), []);
    const since = await ix.query("dog park budget", { k: 20, since: Date.parse("2026-12-08T00:00:00Z") });
    assert.ok(since.length > 0 && since.every((h) => h.rec.includes("Dogs")));
    const until = await ix.query("dog park budget", { k: 20, until: Date.parse("2026-12-07T23:59:00Z") });
    assert.ok(until.length > 0 && until.every((h) => h.rec.includes("Budget")));
    const r2 = await ix.sync(saveDir);
    assert.deepEqual([r2.indexed, r2.skipped], [0, 2]);
    assert.equal(emb.texts, used + 6); // only the six queries above were embedded, no passage
    assert.equal(ix.stats().recordings, 2);
    ix.close();
  });

  it("re-chunks only changed recordings (reusing unchanged passages) and removes deleted ones", async () => {
    seed();
    const emb = counting();
    const ix = createVectorIndex({ dir, embedder: emb });
    await ix.sync(saveDir);
    const before = emb.texts;
    const budget = path.join(saveDir, "2026-12-07_1000 Budget");
    fs.writeFileSync(path.join(budget, "summary.md"), "## Summary\n- The team reviewed the quarterly budget.\n\n## Decisions\n- Approve the new vendor contract.\n");
    const r = await ix.sync(saveDir);
    assert.equal(r.indexed, 1);
    assert.equal(r.skipped, 1);
    assert.ok(emb.texts - before <= 3, "only new passages are embedded");
    assert.equal((await ix.query("vendor contract", { kinds: ["summary"] }))[0].rec.includes("Budget"), true);
    assert.deepEqual(await ix.query("revise infrastructure", { kinds: ["action"] }), []); // the old action item is gone
    fs.rmSync(path.join(saveDir, "2026-12-08_1000 Dogs"), { recursive: true });
    const r3 = await ix.sync(saveDir);
    assert.equal(r3.removed, 1);
    assert.deepEqual(await ix.query("dog park", { rec: "2026-12-08_1000 Dogs" }), []);
    assert.equal(ix.stats().recordings, 1);
    ix.close();
  });

  it("skips a recording still in progress and a folder without meta.json", async () => {
    writeRec(saveDir, "live", { state: "recording", rows: [{ text: "this is still being recorded now" }] });
    fs.mkdirSync(path.join(saveDir, "empty"));
    const ix = createVectorIndex({ dir, embedder: createLocalEmbedder() });
    const r = await ix.sync(saveDir);
    assert.equal(r.indexed, 0);
    assert.equal(ix.stats().passages, 0);
    ix.close();
  });

  it("re-indexes on a provider switch and never mixes dimensions", async () => {
    seed();
    const ix = createVectorIndex({ dir, embedder: createLocalEmbedder() });
    await ix.sync(saveDir);
    const localPassages = ix.stats().passages;
    assert.ok(localPassages > 0);
    // a 3-dimension provider with its own id
    const tiny = { id: "tiny-3", embed: async (texts) => texts.map((t) => Float32Array.from([t.length % 7, 1, t.includes("dog") ? 5 : 0]).map((x, _, a) => x / Math.hypot(...a))) };
    ix.setEmbedder(tiny);
    assert.deepEqual(await ix.query("dog"), []); // old vectors are never compared with the new model's
    const r = await ix.sync(saveDir);
    assert.equal(r.indexed, 2);
    const s = ix.stats();
    assert.equal(s.dim, 3);
    assert.equal(s.model, "tiny-3");
    const hits = await ix.query("dog");
    assert.ok(hits.length > 0);
    const rows = new (require("node:sqlite").DatabaseSync)(ix.file).prepare("SELECT DISTINCT model, dim FROM chunks").all();
    assert.deepEqual(rows.map((x) => [x.model, x.dim]), [["tiny-3", 3]]);
    ix.close();
  });

  it("matches a brute-force reference", async () => {
    for (let i = 0; i < 6; i++) writeRec(saveDir, `r${i}`, { rows: Array.from({ length: 8 }, (_, j) => ({ text: `meeting ${i} item ${j} about ${["budget", "dogs", "cloud", "hiring"][(i + j) % 4]} planning` })) });
    const emb = createLocalEmbedder();
    const ix = createVectorIndex({ dir, embedder: emb });
    await ix.sync(saveDir);
    const q = "cloud planning";
    const [qv] = await emb.embed([q]);
    const m = ix._loadMatrix(emb.id, qv.length);
    const ref = [];
    for (let i = 0; i < m.n; i++) ref.push([dot(m.vecs.subarray(i * m.dim, (i + 1) * m.dim), qv), i]);
    ref.sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    const got = ix._scan(m, qv, 7);
    assert.deepEqual(got.map((g) => g.item), ref.slice(0, 7).map((r) => r[1]));
    const hits = await ix.query(q, { k: 7 });
    assert.equal(hits.length, 7);
    assert.deepEqual(hits.map((h) => h.score), hits.map((h) => h.score).sort((a, b) => b - a));
    ix.close();
  });

  it("writes the index 0600 in a 0700 folder", async () => {
    seed();
    const ix = createVectorIndex({ dir, embedder: createLocalEmbedder() });
    await ix.sync(saveDir);
    assert.equal(fs.statSync(ix.file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
    ix.close();
  });

  it("recovers from a corrupt or foreign index file", async () => {
    seed();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "recorder-search-index.sqlite"), "this is not a database at all, just text".repeat(50));
    const warnings = [];
    const ix = createVectorIndex({ dir, embedder: createLocalEmbedder(), log: { warn: (m, d) => warnings.push([m, d]) } });
    const r = await ix.sync(saveDir);
    assert.equal(r.indexed, 2);
    assert.ok(warnings.length > 0);
    assert.ok(!JSON.stringify(warnings).includes("budget"));
    ix.close();
    // an older schema version is also replaced
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(path.join(dir, "recorder-search-index.sqlite"));
    db.exec("UPDATE meta SET v = '0'");
    db.close();
    const ix2 = createVectorIndex({ dir, embedder: createLocalEmbedder(), log: { warn() {} } });
    assert.equal((await ix2.sync(saveDir)).indexed, 2);
    ix2.close();
  });

  it("refuses recording names that are paths", async () => {
    const ix = createVectorIndex({ dir, embedder: createLocalEmbedder() });
    for (const bad of ["../x", "a/b", "..", ".", "", ".hidden", "a\\b", "x\0y"]) {
      assert.equal(isRecName(bad), false);
      assert.throws(() => ix.removeRecording(bad), { code: "EBADREC" });
      await assert.rejects(ix.query("hello world", { rec: bad }), { code: "EBADREC" });
    }
    assert.equal(isRecName("2026-12-07_1000 Budget review"), true);
    ix.close();
  });

  it("does not follow a symlinked folder out of the save folder", async () => {
    const outside = path.join(tmp, "outside");
    writeRec(outside, "secret", { rows: [{ text: "classified information about the merger" }] });
    fs.symlinkSync(path.join(outside, "secret"), path.join(saveDir, "link"));
    const ix = createVectorIndex({ dir, embedder: createLocalEmbedder() });
    const r = await ix.sync(saveDir);
    assert.equal(r.indexed, 0);
    ix.close();
  });

  it("stops cleanly when aborted during a sync and finishes on the next one", async () => {
    for (let i = 0; i < 5; i++) writeRec(saveDir, `r${i}`, { rows: [{ text: `meeting number ${i} discussed hiring plans` }] });
    const ac = new AbortController();
    const base = createLocalEmbedder();
    let n = 0;
    const emb = { id: base.id, embed: async (t) => (++n === 2 && ac.abort(), base.embed(t)) };
    const ix = createVectorIndex({ dir, embedder: emb });
    const r = await ix.sync(saveDir, { signal: ac.signal });
    assert.equal(r.aborted, true);
    assert.ok(ix.stats().recordings < 5);
    const r2 = await createVectorIndex({ dir, embedder: base }).sync(saveDir);
    assert.equal(r2.aborted, false);
    ix.close();
  });

  it("reports an embedder failure without touching what is indexed", async () => {
    seed();
    const ix = createVectorIndex({ dir, embedder: createLocalEmbedder() });
    await ix.sync(saveDir);
    const down = { id: createLocalEmbedder().id, embed: async () => { throw Object.assign(new Error("embeddings: HTTP 503"), { code: "E503" }); } };
    ix.setEmbedder(down);
    fs.appendFileSync(path.join(saveDir, "2026-12-08_1000 Dogs", "notes.md"), "\n\nA new note about training the puppy");
    const r = await ix.sync(saveDir);
    assert.equal(r.failed, 1);
    assert.equal(ix.stats().passages > 0, true);
    ix.close();
  });

  it("rebuild empties the index and a sync fills it again", async () => {
    seed();
    const ix = createVectorIndex({ dir, embedder: createLocalEmbedder() });
    await ix.sync(saveDir);
    ix.rebuild();
    assert.equal(ix.stats().passages, 0);
    assert.equal((await ix.sync(saveDir)).indexed, 2);
    ix.close();
  });
});

describe("hybridMerge (reciprocal rank fusion)", () => {
  const lex = [{ folder: "a", index: 1, line: "x" }, { folder: "b", index: 2, line: "y" }, { folder: "c", index: 3 }];
  const vec = [{ rec: "b", row: 2, kind: "transcript", text: "t" }, { rec: "d", row: 0, kind: "summary", text: "s" }, { rec: "a", row: 1, kind: "transcript", text: "u" }];
  it("ranks a hit found by both lists first and merges its fields", () => {
    const m = hybridMerge(lex, vec, { k: 10 });
    assert.deepEqual(m.slice(0, 2).map((h) => h.rec ?? h.folder).sort(), ["a", "b"]);
    const b = m.find((h) => (h.rec ?? h.folder) === "b");
    assert.deepEqual(b.sources, ["lexical", "vector"]);
    assert.equal(b.text, "t");
    assert.equal(b.line, "y");
    assert.equal(m.length, 4);
  });
  it("uses the weight and respects k", () => {
    assert.equal((hybridMerge(lex, vec, { weight: 1 })[0].rec), "b");
    assert.equal(hybridMerge(lex, vec, { weight: 0, k: 1 })[0].folder, "a");
    assert.equal(hybridMerge(lex, vec, { k: 2 }).length, 2);
  });
  it("handles an empty side, repeated hits and does not change its inputs", () => {
    const copy = JSON.stringify([lex, vec]);
    assert.deepEqual(hybridMerge([], vec, { k: 3 }).map((h) => h.rec), ["b", "d", "a"]);
    assert.equal(hybridMerge(lex, []).length, 3);
    assert.equal(hybridMerge([lex[0], lex[0]], []).length, 1);
    hybridMerge(lex, vec);
    assert.equal(JSON.stringify([lex, vec]), copy);
    assert.deepEqual(hybridMerge(null, undefined), []);
  });
  it("scores follow 1/(60+rank)", () => {
    const m = hybridMerge([{ rec: "x", row: 0 }], [{ rec: "x", row: 0 }], { weight: 0.5 });
    assert.ok(Math.abs(m[0].score - 1 / 61) < 1e-12);
  });
});
