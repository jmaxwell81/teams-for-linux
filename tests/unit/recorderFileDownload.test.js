const { test } = require("node:test");
const assert = require("node:assert");
const { isFileUrl, downloadFile } = require("../../app/plugins/recorder/fileDownload");

const { EventEmitter } = require("node:events");

// A fake net ClientRequest: `script` decides what the server does for each URL.
const makeNet = (script) => {
  const asked = [];
  const make = (url) => {
    asked.push(url);
    const req = new EventEmitter();
    req.aborted = false;
    req.abort = () => { req.aborted = true; };
    req.followRedirect = () => setImmediate(() => make2(req.redirectTo));
    const make2 = (to) => { asked.push(to); respond(req, to); };
    const respond = (r, u) => {
      const step = script(u);
      if (step.redirect) { r.redirectTo = step.redirect; return r.emit("redirect", 302, "GET", step.redirect, {}); }
      const res = new EventEmitter();
      res.statusCode = step.status ?? 200;
      res.headers = step.headers ?? {};
      r.emit("response", res);
      for (const c of step.chunks ?? []) res.emit("data", Buffer.from(c));
      res.emit("end");
    };
    req.end = () => setImmediate(() => respond(req, url));
    return req;
  };
  return { make, asked };
};

test("only https addresses on Microsoft file hosts are fetched", () => {
  assert.equal(isFileUrl("https://contoso.sharepoint.com/sites/a/Plan.docx"), true);
  assert.equal(isFileUrl("https://teams.microsoft.com/x"), true);
  assert.equal(isFileUrl("http://contoso.sharepoint.com/x"), false);
  assert.equal(isFileUrl("https://evil.example/x"), false);
  assert.equal(isFileUrl("https://sharepoint.com.evil.example/x"), false);
  assert.equal(isFileUrl("https://127.0.0.1/x"), false);
  assert.equal(isFileUrl("https://user:pw@contoso.sharepoint.com/x"), false);
  assert.equal(isFileUrl("file:///etc/passwd"), false);
});

test("a redirect inside the allowed hosts is followed, one off them is refused", async () => {
  const ok = makeNet((u) => (u.includes("a.sharepoint.com") ? { redirect: "https://b.sharepoint.com/f" } : { chunks: [[1, 2, 3]] }));
  assert.deepEqual([...(await downloadFile(ok.make, "https://a.sharepoint.com/f", { maxBytes: 100 }))], [1, 2, 3]);
  const evil = makeNet(() => ({ redirect: "http://127.0.0.1/admin" }));
  assert.equal(await downloadFile(evil.make, "https://a.sharepoint.com/f", { maxBytes: 100 }), null);
  assert.deepEqual(evil.asked, ["https://a.sharepoint.com/f"]); // never asked for the internal address
  const loop = makeNet(() => ({ redirect: "https://a.sharepoint.com/again" }));
  assert.equal(await downloadFile(loop.make, "https://a.sharepoint.com/f", { maxBytes: 100 }), null);
});

test("the size cap counts the bytes received, not the header", async () => {
  const big = makeNet(() => ({ chunks: [new Array(60).fill(1), new Array(60).fill(1)] })); // no content-length
  assert.equal(await downloadFile(big.make, "https://a.sharepoint.com/f", { maxBytes: 100 }), null);
  const lying = makeNet(() => ({ headers: { "content-length": "999999" }, chunks: [[1]] }));
  assert.equal(await downloadFile(lying.make, "https://a.sharepoint.com/f", { maxBytes: 100 }), null);
  const refused = makeNet(() => ({ status: 403 }));
  assert.equal(await downloadFile(refused.make, "https://a.sharepoint.com/f", { maxBytes: 100 }), null);
});
