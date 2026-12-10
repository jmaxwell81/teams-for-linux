'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const { captionHealth, describeStall, describeAsr, watchdogMinutes } = require('../../app/plugins/recorder/captionWatchdog');

const MIN = 60000;
const base = { recording: true, callActive: true, minutes: 3, recordingSince: 0, callSince: 0, lastCaptionAt: 0 };

describe('watchdogMinutes', () => {
	it('defaults to 3, keeps 0 (off), clamps and rejects junk', () => {
		assert.strictEqual(watchdogMinutes(undefined), 3);
		assert.strictEqual(watchdogMinutes(0), 0);
		assert.strictEqual(watchdogMinutes(5), 5);
		assert.strictEqual(watchdogMinutes(-1), 3);
		assert.strictEqual(watchdogMinutes('abc'), 3);
		assert.strictEqual(watchdogMinutes(100000), 120);
	});
});

describe('captionHealth', () => {
	it('is stalled once the silence reaches the limit in a live call', () => {
		assert.strictEqual(captionHealth({ ...base, now: 3 * MIN - 1 }).stalled, false);
		assert.strictEqual(captionHealth({ ...base, now: 3 * MIN }).stalled, true);
	});

	it('counts silence from the last caption, not from the start', () => {
		const h = captionHealth({ ...base, now: 10 * MIN, lastCaptionAt: 9 * MIN });
		assert.deepStrictEqual(h, { stalled: false, silentMs: MIN });
	});

	it('gives a recording started mid-call, and a resumed call, the full allowance', () => {
		assert.strictEqual(captionHealth({ ...base, now: 20 * MIN, recordingSince: 18 * MIN }).stalled, false);
		assert.strictEqual(captionHealth({ ...base, now: 20 * MIN, callSince: 19 * MIN }).stalled, false);
	});

	it('is never stalled when off, not recording or not in a call', () => {
		assert.strictEqual(captionHealth({ ...base, now: 99 * MIN, minutes: 0 }).stalled, false);
		assert.strictEqual(captionHealth({ ...base, now: 99 * MIN, recording: false }).stalled, false);
		assert.strictEqual(captionHealth({ ...base, now: 99 * MIN, callActive: false }).stalled, false);
	});

	it('uses the default when minutes is missing', () => {
		assert.strictEqual(captionHealth({ ...base, minutes: undefined, now: 3 * MIN }).stalled, true);
	});
});

describe('describeStall', () => {
	const asr = { endpoint: null, audio: false, segments: 0 };
	it('says the panel is missing and what to do', () => {
		const t = describeStall({ silentMs: 4 * MIN, renderer: { panelFound: false, enableTried: false, enableClicked: false }, asr });
		assert.match(t, /No captions for 4 min/);
		assert.match(t, /Turn on Live Captions/);
		assert.match(t, /not configured/);
	});

	it('mentions an automatic attempt when the renderer clicked', () => {
		const t = describeStall({ silentMs: 3 * MIN, renderer: { panelFound: false, enableTried: true, enableClicked: true }, asr });
		assert.match(t, /tried to turn captions on/);
	});

	it('distinguishes an open panel and a silent renderer', () => {
		assert.match(describeStall({ silentMs: 3 * MIN, renderer: { panelFound: true }, asr }), /panel is open/);
		assert.match(describeStall({ silentMs: 3 * MIN, renderer: null, asr }), /No Teams window has reported/);
	});

	it('reports the speech-to-text fallback state', () => {
		assert.match(describeAsr({ endpoint: 'http://x', audio: false, segments: 0 }), /recorder.audio is off/);
		assert.match(describeAsr({ endpoint: 'http://x', audio: true, segments: 0 }), /not produced any text/);
		assert.match(describeAsr({ endpoint: 'http://x', audio: true, segments: 2 }), /2 segments transcribed/);
		assert.match(describeAsr({ endpoint: 'http://x', audio: true, segments: 1 }), /1 segment transcribed/);
	});

	it('never includes caption text or names (it takes none)', () => {
		const t = describeStall({ silentMs: 3 * MIN, renderer: null, asr });
		assert.doesNotMatch(t, /@|http/);
	});
});
