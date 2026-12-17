"use strict";

const { describe, it, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createEndpointEmbedder, resolveEmbeddingsConfig, isLoopbackHost } = require("../../app/plugins/recorder/vectorEmbedders");
const SearchIndexService = require("../../app/plugins/recorder/vectorSearch");

/** A local /v1/embeddings server: `handler(req, body, res)` can override; the default answers every input with a 4-d vector. */
function serve(handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : {};
      seen.push({ url: req.url, auth: req.headers.authorization, body });
      if (handler?.(req, body, res, seen)) return;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ data: body.input.map((t, i) => ({ index: i, embedding: [t.length, 1, 2, 3] })) }));
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, seen, url: `http://127.0.0.1:${server.address().port}` })));
}

describe("endpoint embedder", () => {
  const servers = [];
  after(() => servers.forEach((s) => s.server.close()));
  const start = async (h) => {
    const s = await serve(h);
    servers.push(s);
    return s;
  };

  it("posts batches to /v1/embeddings and returns normalised vectors in order", async () => {
    const s = await start();
    const e = createEndpointEmbedder({ endpoint: `${s.url}/v1`, model: "m1" }, { batchSize: 2 });
    const out = await e.embed(["a", "bbb", "cc", "dddd", "e"]);
    assert.equal(out.length, 5);
    assert.equal(s.seen.length, 3);
    assert.ok(s.seen.every((x) => x.url === "/v1/embeddings" && x.body.model === "m1"));
    assert.deepEqual(s.seen.map((x) => x.body.input.length), [2, 2, 1]);
    for (const v of out) assert.ok(Math.abs(v.reduce((a, x) => a + x * x, 0) - 1) < 1e-5);
    assert.ok(out[1][0] > out[0][0]); // order kept: "bbb" is longer than "a"
    assert.equal(e.id, "endpoint:m1");
    assert.equal(e.remote, false);
  });

  it("restores the response order from the index field", async () => {
    const s = await start((req, body, res) => {
      res.end(JSON.stringify({ data: [{ index: 1, embedding: [0, 1] }, { index: 0, embedding: [1, 0] }] }));
      return true;
    });
    const out = await createEndpointEmbedder({ endpoint: s.url, model: "m" }).embed(["x", "y"]);
    assert.deepEqual([...out[0]], [1, 0]);
  });

  it("sends the key as a bearer header over loopback", async () => {
    const s = await start();
    await createEndpointEmbedder({ endpoint: s.url, model: "m", apiKey: " sk-test " }).embed(["x"]);
    assert.equal(s.seen[0].auth, "Bearer sk-test");
  });

  it("retries a 503 and then succeeds, but not a 400", async () => {
    let n = 0;
    const flaky = await start((req, body, res) => (++n < 3 ? (res.statusCode = 503, res.end("no"), true) : false));
    const out = await createEndpointEmbedder({ endpoint: flaky.url, model: "m" }, { backoffMs: 1 }).embed(["x"]);
    assert.equal(out.length, 1);
    assert.equal(n, 3);
    let m = 0;
    const bad = await start((req, body, res) => (m++, (res.statusCode = 400), res.end("secret echo of input"), true));
    await assert.rejects(createEndpointEmbedder({ endpoint: bad.url, model: "m" }, { backoffMs: 1 }).embed(["x"]), (e) => /HTTP 400/.test(e.message) && !/secret/.test(e.message));
    assert.equal(m, 1);
  });

  it("gives up after the retries", async () => {
    let n = 0;
    const s = await start((req, body, res) => (n++, (res.statusCode = 500), res.end(), true));
    await assert.rejects(createEndpointEmbedder({ endpoint: s.url, model: "m" }, { retries: 1, backoffMs: 1 }).embed(["x"]), /HTTP 500/);
    assert.equal(n, 2);
  });

  it("times out a server that never answers", async () => {
    const s = await start(() => true);
    const t = Date.now();
    await assert.rejects(createEndpointEmbedder({ endpoint: s.url, model: "m" }, { timeoutMs: 80, retries: 0 }).embed(["x"]), (e) => e.code === "ETIMEDOUT");
    assert.ok(Date.now() - t < 2000);
  });

  it("rejects malformed answers: wrong count, bad numbers, changing dimension", async () => {
    const wrong = await start((req, body, res) => (res.end(JSON.stringify({ data: [] })), true));
    await assert.rejects(createEndpointEmbedder({ endpoint: wrong.url, model: "m" }).embed(["x"]), /wrong number/);
    const nan = await start((req, body, res) => (res.end(JSON.stringify({ data: [{ index: 0, embedding: ["a"] }] })), true));
    await assert.rejects(createEndpointEmbedder({ endpoint: nan.url, model: "m" }).embed(["x"]), /bad vector/);
    let n = 0;
    const drift = await start((req, body, res) => (res.end(JSON.stringify({ data: [{ index: 0, embedding: n++ === 0 ? [1, 2] : [1, 2, 3] }] })), true));
    const e = createEndpointEmbedder({ endpoint: drift.url, model: "m" }, { batchSize: 1 });
    await assert.rejects(e.embed(["a", "b"]), /dimension/);
  });

  it("stops at once on an abort", async () => {
    const s = await start(() => true);
    const ac = new AbortController();
    const p = createEndpointEmbedder({ endpoint: s.url, model: "m" }, { timeoutMs: 5000 }).embed(["x"], { signal: ac.signal });
    setTimeout(() => ac.abort(), 30);
    await assert.rejects(p);
  });

  it("does not follow redirects", async () => {
    const s = await start((req, body, res) => (res.statusCode = 302, res.setHeader("Location", "http://127.0.0.1:1/x"), res.end(), true));
    await assert.rejects(createEndpointEmbedder({ endpoint: s.url, model: "m" }, { retries: 0 }).embed(["x"]));
  });

  it("validates the configuration", () => {
    assert.equal(resolveEmbeddingsConfig({ endpoint: "" }), null);
    assert.equal(resolveEmbeddingsConfig({ endpoint: "ftp://x" }), null);
    assert.equal(resolveEmbeddingsConfig({ endpoint: "http://user:pw@127.0.0.1" }), null);
    assert.equal(resolveEmbeddingsConfig({ endpoint: "http://example.com", apiKey: "k" }), null); // key over plain http to another host
    assert.equal(resolveEmbeddingsConfig({ endpoint: "https://example.com/v1", apiKey: "k" }).remote, true);
    assert.equal(resolveEmbeddingsConfig({ endpoint: "http://127.0.0.1:11434/v1/", model: "bge-m3" }).base, "http://127.0.0.1:11434");
    assert.equal(resolveEmbeddingsConfig({ endpoint: "http://localhost:8080" }).remote, false);
    assert.equal(createEndpointEmbedder({ endpoint: "nope" }), null);
    assert.deepEqual(["localhost", "127.0.0.5", "::1", "[::1]", "10.0.0.1", "example.com", "127.evil.com"].map(isLoopbackHost), [true, true, true, true, false, false, false]);
  });
});

describe("search service", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vecsvc-"));
  after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const mk = (cfg) => new SearchIndexService({ getConfig: () => cfg, getSaveDir: () => path.join(tmp, "rec"), dir: path.join(tmp, "idx"), log: { warn() {} } });

  it("reports off, builds nothing and falls back when the mode is off", async () => {
    const svc = mk({ mode: "off" });
    assert.deepEqual(await svc.semanticSearch("hello there"), { ok: false, reason: "off" });
    assert.equal(svc.status().mode, "off");
    svc.trigger();
    svc.dispose();
  });

  it("says not-ready on an empty index and warns about a remote endpoint", async () => {
    const svc = mk({ mode: "local" });
    assert.deepEqual(await svc.semanticSearch("hello there"), { ok: false, reason: "not-ready" });
    svc.dispose();
    const remote = mk({ mode: "endpoint", embeddings: { endpoint: "https://embeddings.example.com", model: "m" } });
    assert.equal(remote.status().remote, true);
    remote.dispose();
    const bad = mk({ mode: "endpoint", embeddings: { endpoint: "nonsense" } });
    assert.deepEqual(await bad.semanticSearch("hello there"), { ok: false, reason: "off" });
    bad.dispose();
  });
});
