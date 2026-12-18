'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const R = require('../../app/plugins/recorder/viewer/demoRange');

const dir = path.join(__dirname, '..', '..', 'app', 'plugins', 'recorder', 'viewer');
const src = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
const D = 600000; // 10 min
const shots = [60000, 120000, 300000, 540000].map((timestampMs, index) => ({ index, timestampMs, elapsed: '', auto: true }));

describe('demoRange time text', () => {
	it('parses mm:ss and h:mm:ss', () => {
		assert.strictEqual(R.parseTime('05:30'), 330000);
		assert.strictEqual(R.parseTime(' 5:30 '), 330000);
		assert.strictEqual(R.parseTime('1:05:30'), 3930000);
		assert.strictEqual(R.parseTime('90:00'), 5400000);
		assert.strictEqual(R.parseTime('0:00'), 0);
	});
	it('rejects everything else', () => {
		for (const bad of ['', '5', '05:60', '1:75:00', 'ab:cd', '1:2:3:4', '-1:00', '5:3.5', null, undefined]) assert.ok(Number.isNaN(R.parseTime(bad)), String(bad));
	});
	it('formats and round trips', () => {
		assert.strictEqual(R.formatTime(0), '00:00');
		assert.strictEqual(R.formatTime(330999), '05:30');
		assert.strictEqual(R.formatTime(3930000), '1:05:30');
		assert.strictEqual(R.formatTime(-5), '00:00');
		for (const ms of [0, 1000, 59000, 330000, 3930000]) assert.strictEqual(R.parseTime(R.formatTime(ms)), ms);
	});
});

describe('demoRange clamping and defaults', () => {
	it('keeps the range inside the recording with a minimum gap', () => {
		assert.deepStrictEqual(R.clampRange({ startMs: -5, endMs: D + 99 }, D), { startMs: 0, endMs: D });
		assert.deepStrictEqual(R.clampRange({ startMs: 5000, endMs: 5000 }, D), { startMs: 5000, endMs: 6000 });
		assert.deepStrictEqual(R.clampRange({ startMs: 9000, endMs: 2000 }, D), { startMs: 9000, endMs: 10000 });
		assert.deepStrictEqual(R.clampRange({ startMs: D, endMs: D }, D), { startMs: D - 1000, endMs: D });
		assert.deepStrictEqual(R.clampRange({ startMs: 0, endMs: 0 }, 400), { startMs: 0, endMs: 400 });
	});
	it('defaults to the plan range, else first to last screenshot, else the whole recording', () => {
		assert.deepStrictEqual(R.defaultRange({ durationMs: D, range: { startMs: 60000, endMs: 540000 }, shots }), { startMs: 60000, endMs: 540000 });
		assert.deepStrictEqual(R.defaultRange({ durationMs: D, shots }), { startMs: 60000, endMs: 540000 });
		assert.deepStrictEqual(R.defaultRange({ durationMs: D, shots: [shots[1]] }), { startMs: 120000, endMs: 121000 });
		assert.deepStrictEqual(R.defaultRange({ durationMs: D, shots: [] }), { startMs: 0, endMs: D });
		assert.deepStrictEqual(R.wholeRange(D), { startMs: 0, endMs: D });
	});
});

describe('demoRange handles', () => {
	const r = { startMs: 60000, endMs: 540000 };
	it('moves one end and never crosses the other', () => {
		assert.deepStrictEqual(R.moveHandle(r, 'start', 100000, D), { startMs: 100000, endMs: 540000 });
		assert.deepStrictEqual(R.moveHandle(r, 'start', 999999, D), { startMs: 539000, endMs: 540000 });
		assert.deepStrictEqual(R.moveHandle(r, 'start', -50, D), { startMs: 0, endMs: 540000 });
		assert.deepStrictEqual(R.moveHandle(r, 'end', 10, D), { startMs: 60000, endMs: 61000 });
		assert.deepStrictEqual(R.moveHandle(r, 'end', D * 2, D), { startMs: 60000, endMs: D });
	});
	it('keys: arrows 1 s, Shift 10 s, Page 30 s, Home/End, others ignored', () => {
		assert.strictEqual(R.keyTarget(r, 'start', 'ArrowRight', false, D).startMs, 61000);
		assert.strictEqual(R.keyTarget(r, 'start', 'ArrowLeft', true, D).startMs, 50000);
		assert.strictEqual(R.keyTarget(r, 'end', 'PageUp', false, D).endMs, 570000);
		assert.strictEqual(R.keyTarget(r, 'end', 'End', false, D).endMs, D);
		assert.strictEqual(R.keyTarget(r, 'start', 'Home', false, D).startMs, 0);
		assert.strictEqual(R.keyTarget(r, 'start', 'a', false, D), null);
	});
	it('maps times to bar positions and back', () => {
		assert.strictEqual(R.toFrac(300000, D), 0.5);
		assert.strictEqual(R.toFrac(5, 0), 0);
		assert.strictEqual(R.toFrac(D * 3, D), 1);
		assert.strictEqual(R.fromFrac(0.25, D), 150000);
		assert.strictEqual(R.fromFrac(-1, D), 0);
		assert.strictEqual(R.fromFrac(9, D), D);
	});
});

describe('demoRange counts', () => {
	it('counts the screenshots inside the range, ends included', () => {
		assert.strictEqual(R.shotsInside(shots, { startMs: 60000, endMs: 300000 }).length, 3);
		assert.strictEqual(R.shotsInside(shots, { startMs: 61000, endMs: 299000 }).length, 1);
		assert.strictEqual(R.shotsInside(undefined, { startMs: 0, endMs: 1 }).length, 0);
	});
	it('estimates steps from the count and the maximum', () => {
		assert.strictEqual(R.estimateSteps(8, 20), 8);
		assert.strictEqual(R.estimateSteps(50, 20), 20);
		assert.strictEqual(R.estimateSteps(0, 20), 0);
	});
	it('writes the live line and warns on zero', () => {
		const s = R.summarize(shots, { startMs: 60000, endMs: 540000 }, 20);
		assert.strictEqual(s.text, '4 screenshots, about 4 steps, 08:00 long.');
		assert.strictEqual(s.warn, false);
		assert.strictEqual(R.summarize(shots, { startMs: 60000, endMs: 300000 }, 2).text, '3 screenshots, about 2 steps, 04:00 long.');
		assert.match(R.summarize(shots, { startMs: 61000, endMs: 62000 }, 20).text, /^No screenshots between 01:01 and 01:02/);
		assert.strictEqual(R.summarize(shots, { startMs: 61000, endMs: 62000 }, 20).warn, true);
		assert.match(R.summarize([shots[0]], { startMs: 0, endMs: 61000 }, 20).text, /^1 screenshot, about 1 step,/);
	});
	it('finds the first and last screenshot inside', () => {
		const e = R.edgeShots(shots, { startMs: 100000, endMs: 400000 });
		assert.strictEqual(e.first.index, 1);
		assert.strictEqual(e.last.index, 2);
		assert.deepStrictEqual(R.edgeShots(shots, { startMs: 1, endMs: 2 }), { first: null, last: null });
	});
});

describe('demo dialog source', () => {
	const js = src('demoDialog.js');
	const html = src('viewer.html');
	it('builds with textContent only', () => {
		assert.doesNotMatch(js + src('demoRange.js'), /innerHTML|insertAdjacentHTML|document\.write|outerHTML|eval\(|new Function/);
	});
	it('uses only the contract API', () => {
		const used = new Set([...js.matchAll(/recorderViewer\.(\w+)/g)].map((m) => m[1]));
		assert.deepStrictEqual([...used].sort(), ['demoCancel', 'demoGenerate', 'demoOpen', 'demoPlan', 'onDemoProgress']);
	});
	it('is wired into the page', () => {
		assert.match(html, /id="btn-demo"[^>]*hidden/);
		assert.ok(html.indexOf('demoRange.js') < html.indexOf('demoDialog.js') && html.indexOf('demoDialog.js') < html.indexOf('viewer.js"'));
		assert.match(src('viewer.js'), /fns\.initDemoDialog\(\)/);
	});
	it('shows the button only for finished, non-chat recordings with screenshots', () => {
		assert.match(js, /meta\.kind !== "chat" && meta\.state !== "recording" && meta\.shots\.length > 0/);
	});
	it('names the phases in plain words and sets aria values on the handles', () => {
		for (const t of ['Choosing steps', 'Writing the steps', 'Writing the Markdown', 'Making the PDF', 'Recording the narration', 'Making the video']) assert.ok(js.includes(t), t);
		assert.match(js, /aria-valuemin/);
		assert.match(js, /aria-valuenow/);
		assert.match(js, /role", "alert"/);
	});
});
