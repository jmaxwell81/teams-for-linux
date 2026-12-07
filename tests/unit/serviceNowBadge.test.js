const test = require("node:test");
const assert = require("node:assert");
const { summarize } = require("../../app/plugins/servicenow/summary");

test("a queue with badge:false is left out of the tab count and worst level", () => {
	const r = summarize({ status: "ok", filters: [{ count: 5, level: "ok" }, { count: 7, level: "critical", badge: false }, { count: 2, level: "warn" }] });
	assert.strictEqual(r.label, "7");
	assert.strictEqual(r.level, "warn");
});
