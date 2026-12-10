'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { isGenericName, deriveTitle, shouldSplitOnNameChange, planNameCleanup, readNameRecords } = require('../../app/plugins/recorder/naming');
const { renameRecording } = require('../../app/plugins/recorder/rename');

describe('isGenericName', () => {
	it('is true for names Teams or the recorder fall back to', () => {
		for (const n of ['', '  ', 'Meeting', 'Microsoft Teams', 'Teams', 'Calendar', 'Meeting now', 'Call with Don McMullen', 'Meeting: hello there', '| 2026']) assert.strictEqual(isGenericName(n), true, n);
	});
	it('is false for a real meeting name', () => {
		for (const n of ['Weekly Sync', 'Breakout room 2', 'ServiceNow stand-up', 'Meeting minutes review']) assert.strictEqual(isGenericName(n), false, n);
	});
});

describe('shouldSplitOnNameChange', () => {
	const split = (current, next, enabled = true) => shouldSplitOnNameChange({ enabled, current, next });
	it('splits on a different real name', () => assert.strictEqual(split('Weekly Sync', 'Breakout room 2'), true));
	it('never splits when the option is off', () => assert.strictEqual(split('Weekly Sync', 'Breakout room 2', false), false));
	it('does not split on the same name, however it is spelled', () => {
		assert.strictEqual(split('Weekly Sync', 'weekly  sync'), false);
		assert.strictEqual(split('Weekly Sync', '2026 Weekly Sync'), false, 'a leading number does not count');
	});
	it('does not split when either name is generic or empty', () => {
		assert.strictEqual(split('', 'Weekly Sync'), false, 'the first real name is the title');
		assert.strictEqual(split('Weekly Sync', ''), false);
		assert.strictEqual(split('Weekly Sync', 'Microsoft Teams'), false);
		assert.strictEqual(split('Meeting', 'Weekly Sync'), false);
		assert.strictEqual(split('Weekly Sync', 'Call with Don'), false);
	});
});

describe('deriveTitle', () => {
	it('names the call after the others, not the signed-in user', () => {
		assert.strictEqual(deriveTitle({ participants: ['Lee, Kim', 'McMullen, Don'], selfName: 'Lee, Kim' }), 'Call with Don McMullen');
	});
	it('lists up to three people and counts the rest', () => {
		assert.strictEqual(deriveTitle({ participants: ['A', 'B', 'C', 'D', 'E'] }), 'Call with A, B, C and 2 more');
	});
	it('falls back to the first words of the first caption, starting at a letter', () => {
		assert.strictEqual(deriveTitle({ participants: ['Kim'], selfName: 'Kim', firstText: '1. okay so the agenda for today is three items long' }), 'Meeting: okay so the agenda for today');
	});
	it('is empty when there is nothing to go on', () => assert.strictEqual(deriveTitle({}), ''));
});

describe('planNameCleanup', () => {
	const r = (over) => ({ dir: '/s/x', folder: '2026-12-04_0930', title: '', state: 'complete', participants: [], firstText: '', ...over });
	it('strips a leading number or symbol from a title and plans the folder to match', () => {
		const [i] = planNameCleanup([r({ folder: '2026-12-04_0930 2026 Weekly Sync', title: '2026 Weekly Sync' })]);
		assert.deepStrictEqual([i.from, i.to, i.newFolder], ['2026 Weekly Sync', 'Weekly Sync', '2026-12-04_0930 Weekly Sync']);
	});
	it('leaves a title that already starts with a letter, and its folder, alone', () => {
		assert.deepStrictEqual(planNameCleanup([r({ folder: '2026-12-04_0930 Weekly Sync', title: 'Weekly Sync' })]), []);
		assert.deepStrictEqual(planNameCleanup([r({ folder: '2026-12-04_0930 Weekly Sync (2)', title: 'Weekly Sync' })]), []);
	});
	it('renames only the folder when the title is fine but the folder still starts with a digit', () => {
		const [i] = planNameCleanup([r({ folder: '2026-12-04_0930 12 Weekly Sync', title: 'Weekly Sync' })]);
		assert.deepStrictEqual([i.from, i.to, i.newFolder], ['Weekly Sync', 'Weekly Sync', '2026-12-04_0930 Weekly Sync']);
	});
	it('titles a generic date-only folder from its participants, else its first caption', () => {
		const [a] = planNameCleanup([r({ participants: ['McMullen, Don'] })]);
		assert.deepStrictEqual([a.to, a.newFolder], ['Call with Don McMullen', '2026-12-04_0930 Call with Don McMullen']);
		const [b] = planNameCleanup([r({ firstText: 'Shall we start' })]);
		assert.strictEqual(b.to, 'Meeting: Shall we start');
		assert.deepStrictEqual(planNameCleanup([r()]), [], 'nothing to derive a title from');
	});
	it('gives a title made only of digits a derived one, and skips a recording in progress', () => {
		assert.strictEqual(planNameCleanup([r({ title: '1234', participants: ['Don'] })])[0].to, 'Call with Don');
		assert.deepStrictEqual(planNameCleanup([r({ state: 'recording', title: '1 x' })]), []);
	});
});

describe('Clean up names on disk', () => {
	let base;
	beforeEach(() => {
		base = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-names-'));
	});
	afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

	it('previews from meta.json and applies through renameRecording (title, files, folder)', () => {
		const dir = path.join(base, '2026-12-04_0930');
		fs.mkdirSync(dir);
		fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ state: 'complete', title: '', participants: ['McMullen, Don'], transcript: [{ author: 'McMullen, Don', text: 'Hi' }] }));
		fs.writeFileSync(path.join(dir, 'transcript.md'), '| **Meeting** | |\n');
		const plan = planNameCleanup(readNameRecords(base));
		assert.strictEqual(plan.length, 1);
		const res = renameRecording(plan[0].dir, plan[0].to);
		assert.strictEqual(res.ok, true);
		assert.strictEqual(path.basename(res.folder), plan[0].newFolder);
		assert.strictEqual(JSON.parse(fs.readFileSync(path.join(res.folder, 'meta.json'), 'utf8')).title, 'Call with Don McMullen');
		assert.deepStrictEqual(planNameCleanup(readNameRecords(base)), [], 'a second run finds nothing');
	});
});
