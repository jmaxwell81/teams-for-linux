'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { selectPrunable, readRetentionRecords, applyPrune, setStarred, totalUsage } = require('../../app/plugins/recorder/retention');

const DAY = 86400000;
const NOW = Date.parse('2026-12-10T12:00:00Z');
const rec = (over = {}) => ({ dir: '/r/a', state: 'complete', startTime: NOW - 40 * DAY, endTime: NOW - 40 * DAY + 3600000, starred: false, busy: false, totalBytes: 1000, audioBytes: 600, screenshotBytes: 300, ...over });
const select = (records, o = {}) => selectPrunable(records, { days: 30, now: NOW, ...o });

describe('selectPrunable', () => {
	it('selects nothing when days is 0 (keep forever), negative or not a number', () => {
		assert.deepStrictEqual(select([rec()], { days: 0 }), []);
		assert.deepStrictEqual(select([rec()], { days: -5 }), []);
		assert.deepStrictEqual(select([rec()], { days: 'abc' }), []);
	});

	it('selects a recording older than days and leaves a younger one', () => {
		const old = rec({ dir: '/r/old' });
		const young = rec({ dir: '/r/young', startTime: NOW - 5 * DAY, endTime: NOW - 5 * DAY });
		assert.deepStrictEqual(select([old, young]).map((i) => i.dir), ['/r/old']);
	});

	it('uses the end time, falling back to the start time, and skips a recording with no known date', () => {
		assert.strictEqual(select([rec({ endTime: NOW - DAY })]).length, 0, 'ended yesterday');
		assert.strictEqual(select([rec({ endTime: 0 })]).length, 1, 'start time used');
		assert.strictEqual(select([rec({ endTime: 0, startTime: 0 })]).length, 0, 'unknown age is never pruned');
	});

	it('prunes exactly at the age boundary', () => {
		assert.strictEqual(select([rec({ endTime: NOW - 30 * DAY })]).length, 1);
		assert.strictEqual(select([rec({ endTime: NOW - 30 * DAY + 1 })]).length, 0);
	});

	it('exempts a starred recording when keepStarred is on (the default) and not when it is off', () => {
		assert.strictEqual(select([rec({ starred: true })]).length, 0);
		assert.strictEqual(select([rec({ starred: true })], { keepStarred: false }).length, 1);
	});

	it('never selects a recording in progress, in any state but complete', () => {
		assert.strictEqual(select([rec({ state: 'recording' })]).length, 0);
		assert.strictEqual(select([rec({ state: 'recording' })], { scope: 'folder' }).length, 0);
		assert.strictEqual(select([rec({ state: undefined })]).length, 0);
	});

	it('never selects a busy recording (being recorded, or its summary queued, running or pending)', () => {
		assert.strictEqual(select([rec({ busy: true })]).length, 0);
		assert.strictEqual(select([rec({ busy: true })], { scope: 'folder' }).length, 0);
	});

	it('media scope counts screenshots and audio, or only screenshots with keepAudio', () => {
		assert.deepStrictEqual(select([rec()]), [{ dir: '/r/a', action: 'media', bytes: 900 }]);
		assert.deepStrictEqual(select([rec()], { keepAudio: true }), [{ dir: '/r/a', action: 'media', bytes: 300 }]);
	});

	it('media scope skips a recording with no media left, so a pruned one is not selected again', () => {
		assert.strictEqual(select([rec({ audioBytes: 0, screenshotBytes: 0 })]).length, 0);
		assert.strictEqual(select([rec({ screenshotBytes: 0 })], { keepAudio: true }).length, 0);
	});

	it('folder scope takes the whole folder', () => {
		assert.deepStrictEqual(select([rec({ audioBytes: 0, screenshotBytes: 0 })], { scope: 'folder' }), [{ dir: '/r/a', action: 'folder', bytes: 1000 }]);
	});
});

describe('retention on disk', () => {
	let base;
	beforeEach(() => {
		base = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-retention-'));
	});
	afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

	function make(name, meta = {}, files = {}) {
		const dir = path.join(base, name);
		fs.mkdirSync(dir);
		fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ state: 'complete', startTime: NOW - 60 * DAY, endTime: NOW - 60 * DAY, shots: [{ file: 'screenshot-0001.jpg' }], hasAudio: true, transcript: [], ...meta }));
		fs.writeFileSync(path.join(dir, 'transcript.md'), 'hello');
		for (const [f, size] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), Buffer.alloc(size));
		return dir;
	}

	it('reads sizes and flags per recording, ignoring folders that are not recordings', () => {
		make('a', { starred: true }, { 'audio.webm': 100, 'audio-2.webm': 50, 'screenshot-0001.jpg': 10, 'manual-0001.png': 7 });
		fs.mkdirSync(path.join(base, 'not-a-recording'));
		const [r, ...rest] = readRetentionRecords(base, (dir) => dir.endsWith('a'));
		assert.strictEqual(rest.length, 0);
		assert.strictEqual(r.audioBytes, 150);
		assert.strictEqual(r.screenshotBytes, 10);
		assert.strictEqual(r.totalBytes, 150 + 10 + 7 + 5 + fs.statSync(path.join(base, 'a', 'meta.json')).size);
		assert.strictEqual(r.starred, true);
		assert.strictEqual(r.busy, true);
		assert.strictEqual(totalUsage(base).count, 1);
	});

	it('a media prune removes audio and screenshots, keeps transcript and manual images, and marks meta.json', () => {
		const dir = make('a', {}, { 'audio.webm': 100, 'screenshot-0001.jpg': 10, 'manual-0001.png': 7 });
		const items = selectPrunable(readRetentionRecords(base), { days: 30, now: NOW });
		assert.deepStrictEqual(applyPrune(base, items), { pruned: 1, bytes: 110 });
		assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['manual-0001.png', 'meta.json', 'transcript.md']);
		const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
		assert.deepStrictEqual([meta.shots, meta.hasAudio, typeof meta.prunedAt], [[], false, 'string']);
		assert.strictEqual(selectPrunable(readRetentionRecords(base), { days: 30, now: NOW }).length, 0, 'nothing left to prune');
	});

	it('a media prune with keepAudio keeps the audio', () => {
		const dir = make('a', {}, { 'audio.webm': 100, 'screenshot-0001.jpg': 10 });
		const items = selectPrunable(readRetentionRecords(base), { days: 30, now: NOW, keepAudio: true });
		applyPrune(base, items, { keepAudio: true });
		assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['audio.webm', 'meta.json', 'transcript.md']);
		assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')).hasAudio, true);
	});

	it('a folder prune deletes the recording folder and nothing beside it', () => {
		const dir = make('a', {}, { 'audio.webm': 100 });
		const keep = make('b', { startTime: NOW, endTime: NOW });
		const items = selectPrunable(readRetentionRecords(base), { days: 30, now: NOW, scope: 'folder' });
		assert.strictEqual(applyPrune(base, items).pruned, 1);
		assert.strictEqual(fs.existsSync(dir), false);
		assert.strictEqual(fs.existsSync(keep), true);
	});

	it('applyPrune re-checks: a recording that is in progress now, or sits outside the save folder, is left alone', () => {
		const live = make('live', { state: 'recording' }, { 'audio.webm': 100 });
		const other = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-elsewhere-'));
		fs.writeFileSync(path.join(other, 'meta.json'), JSON.stringify({ state: 'complete' }));
		const out = applyPrune(base, [{ dir: live, action: 'folder', bytes: 1 }, { dir: other, action: 'folder', bytes: 1 }, { dir: path.join(base, 'a', '..', '..'), action: 'folder', bytes: 1 }]);
		assert.strictEqual(out.pruned, 0);
		assert.strictEqual(fs.existsSync(live), true);
		assert.strictEqual(fs.existsSync(other), true);
		fs.rmSync(other, { recursive: true, force: true });
	});

	it('stars and unstars a finished recording but refuses one in progress', () => {
		const dir = make('a');
		assert.deepStrictEqual(setStarred(dir, true), { ok: true, starred: true });
		assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')).starred, true);
		assert.strictEqual(selectPrunable(readRetentionRecords(base), { days: 30, now: NOW, scope: 'folder' }).length, 0);
		setStarred(dir, false);
		assert.strictEqual('starred' in JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')), false);
		const live = make('live', { state: 'recording' });
		assert.strictEqual(setStarred(live, true).ok, false);
	});
});
