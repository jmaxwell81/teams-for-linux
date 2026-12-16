const { test } = require("node:test");
const assert = require("node:assert");
const { split } = require("../../app/plugins/recorder/linkify");

test("web addresses become links and trailing punctuation stays outside", () => {
  assert.deepEqual(split("see https://a.b/c?d=1, then http://x.y."), [
    { text: "see " },
    { text: "https://a.b/c?d=1", href: "https://a.b/c?d=1" },
    { text: ", then " },
    { text: "http://x.y", href: "http://x.y" },
    { text: "." },
  ]);
  assert.deepEqual(split("no links, javascript:alert(1)"), [{ text: "no links, javascript:alert(1)" }]);
});

test("a long run of punctuation is handled in linear time, and an address is bounded", () => {
  const t = Date.now();
  split("http://" + ".".repeat(200000) + "x");
  assert.ok(Date.now() - t < 500);
  const long = split("http://a.b/" + "x".repeat(5000));
  assert.ok(long[0].href.length <= 2048);
});
