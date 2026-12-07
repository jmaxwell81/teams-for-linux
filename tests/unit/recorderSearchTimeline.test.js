'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { searchRecordings, isInsideSaveDir } = require('../../app/plugins/recorder/search');
const T = require('../../app/plugins/recorder/viewer/timeline');

describe('searchRecordings', () => {
	let base;
	before(() => {
		base = fs.mkdtempSync(path.join(os.tmpdir(), 'recorder-search-'));
		const make = (name, title, lines) => {
			const dir = path.join(base, name);
			fs.mkdirSync(dir);
			fs.writeFileSync(path.join(dir, 'transcript.md'), ['# Teams Meeting Transcript', '', '## Transcript', '', ...lines].join('\n'));
			fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ title, recordedAt: '2026-12-01T10:00:00.000Z' }));
		};
		make('2026-12-01_1000 Budget', 'Budget', ['**[00:01]** **Ann:** We need the Budget numbers', '**[00:09]** **Bob:** Friday works']);
		make('2026-12-02_0900 Standup', 'Standup', ['**[00:03]** **Cy:** budget is fine', '**[00:20]** **Cy:** Friday too']);
		fs.mkdirSync(path.join(base, 'not-a-recording'));
	});
	after(() => fs.rmSync(base, { recursive: true, force: true }));

	it('finds hits across folders, newest first, with title, date and row index', () => {
		const hits = searchRecordings(base, 'friday');
		assert.deepStrictEqual(hits.map((h) => [h.title, h.index]), [['Standup', 1], ['Budget', 1]]);
		assert.ok(hits[0].line.includes('Friday too'));
		assert.strictEqual(hits[0].date, '2026-12-01T10:00:00.000Z');
	});

	it('is case-insensitive, ignores header lines and other folders', () => {
		const hits = searchRecordings(base, 'BUDGET');
		assert.deepStrictEqual(hits.map((h) => h.folder), ['2026-12-02_0900 Standup', '2026-12-01_1000 Budget']);
		assert.strictEqual(searchRecordings(base, 'Teams Meeting Transcript').length, 0);
	});

	it('returns nothing for short queries or a missing directory', () => {
		assert.deepStrictEqual(searchRecordings(base, 'a'), []);
		assert.deepStrictEqual(searchRecordings(path.join(base, 'nope'), 'budget'), []);
	});
});

describe('isInsideSaveDir', () => {
	it('accepts subfolders and rejects the root, parents and traversal', () => {
		assert.ok(isInsideSaveDir('/r', '/r/2026 x'));
		assert.ok(!isInsideSaveDir('/r', '/r'));
		assert.ok(!isInsideSaveDir('/r', '/r/../etc'));
		assert.ok(!isInsideSaveDir('/r', '/etc'));
		assert.ok(!isInsideSaveDir('/r', ''));
		assert.ok(!isInsideSaveDir('/r', undefined));
	});
});

describe('viewer timeline helpers', () => {
	const transcript = [{ timestamp: 1000 }, { timestamp: 5000 }, { timestamp: 9000 }];
	const shots = [{ timestamp: 0 }, { timestamp: 5000 }, { timestamp: 10000 }];

	it('entryIndexAt finds the line being spoken at a time', () => {
		assert.strictEqual(T.entryIndexAt(transcript, 500), -1);
		assert.strictEqual(T.entryIndexAt(transcript, 1000), 0);
		assert.strictEqual(T.entryIndexAt(transcript, 6000), 1);
		assert.strictEqual(T.entryIndexAt(transcript, 99999), 2);
		assert.strictEqual(T.entryIndexAt([], 5), -1);
	});

	it('shot lookups', () => {
		assert.strictEqual(T.closestShotIndex(shots, 6000), 1);
		assert.strictEqual(T.closestShotIndex([], 6000), -1);
		assert.strictEqual(T.shotIndexAt(shots, 7000), 1);
	});

	it('audioSeconds maps a transcript time into the audio file', () => {
		assert.strictEqual(T.audioSeconds(12500, 2500), 10);
		assert.strictEqual(T.audioSeconds(1000, 5000), 0);
		assert.strictEqual(T.audioSeconds(3000, undefined), 3);
	});
});
