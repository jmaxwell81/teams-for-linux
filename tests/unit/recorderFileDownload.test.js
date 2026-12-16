const { test } = require("node:test");
const assert = require("node:assert");
const { isFileUrl, downloadFile } = require("../../app/plugins/recorder/fileDownload");

const body = (bytes) => new ReadableStream({ start(c) { for (const b of bytes) c.enqueue(new Uint8Array(b)); c.close(); } });
const reply = (status, bytes, headers = {}) => ({ status, ok: status >= 200 && status < 300, headers: new Headers(headers), body: bytes ? body(bytes) : null });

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

test("a redirect off the allowed hosts is refused, and one inside them is followed", async () => {
  const seen = [];
  const hop = async (url) => {
    seen.push(url);
    if (url.includes("a.sharepoint.com")) return reply(302, null, { location: "https://b.sharepoint.com/f" });
    if (url.includes("b.sharepoint.com")) return reply(200, [[1, 2, 3]]);
    return reply(500);
  };
  assert.deepEqual([...(await downloadFile(hop, "https://a.sharepoint.com/f", { maxBytes: 100 }))], [1, 2, 3]);
  const evil = async () => reply(302, null, { location: "http://127.0.0.1/admin" });
  assert.equal(await downloadFile(evil, "https://a.sharepoint.com/f", { maxBytes: 100 }), null);
});

test("the size cap counts the bytes received, not the header", async () => {
  const big = async () => reply(200, [new Array(60).fill(1), new Array(60).fill(1)], {}); // no content-length
  assert.equal(await downloadFile(big, "https://a.sharepoint.com/f", { maxBytes: 100 }), null);
  const lying = async () => reply(200, [[1]], { "content-length": "999999" });
  assert.equal(await downloadFile(lying, "https://a.sharepoint.com/f", { maxBytes: 100 }), null);
});
