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
