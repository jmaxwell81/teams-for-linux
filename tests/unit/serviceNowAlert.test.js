const test = require("node:test");
const assert = require("node:assert");
const { summarize } = require("../../app/plugins/servicenow/summary");

test("an alerting queue sets the tab colour", () => {
	const r = summarize({ status: "ok", filters: [{ count: 1, level: "ok", alerting: true, alert: { when: "new", color: "#ff0000" }, name: "P1" }] });
	assert.strictEqual(r.color, "#ff0000");
	assert.strictEqual(r.level, "alert");
});
test("no alert keeps the level colour", () => {
	assert.strictEqual(summarize({ status: "ok", filters: [{ count: 1, level: "ok", alert: { when: "new", color: "#ff0000" }, name: "P1" }] }).level, "ok");
});
