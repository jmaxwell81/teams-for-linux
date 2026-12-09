const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { renameRecording } = require('../../app/plugins/recorder/rename');
const { summarizeMissing } = require('../../app/plugins/recorder/summarizer');

let base;
beforeEach(() => {
	base = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-'));
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

function recording(name, meta, files = {}) {
	const dir = path.join(base, name);
	fs.mkdirSync(dir);
	fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ state: 'complete', title: '', recordedAt: new Date().toISOString(), transcript: Array.from({ length: 6 }, (_, i) => ({ text: `t${i}` })), ...meta }));
	for (const [f, c] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), c);
	return dir;
}

describe('renameRecording', () => {
	it('renames the folder keeping its date stamp, and retitles meta, transcript and summary', () => {
		const dir = recording('2026-12-09_0858', {}, { 'transcript.md': '# Teams Meeting Transcript\n\n| | |\n|---|---|\n| **Meeting** | |\n', 'summary.md': 'Decisions\n' });
		const r = renameRecording(dir, '  Standup: ServiceNow / Team ');
		assert.strictEqual(r.ok, true);
		assert.strictEqual(path.basename(r.folder), '2026-12-09_0858 Standup ServiceNow Team');
		assert.strictEqual(JSON.parse(fs.readFileSync(path.join(r.folder, 'meta.json'), 'utf8')).title, 'Standup: ServiceNow / Team');
		assert.match(fs.readFileSync(path.join(r.folder, 'transcript.md'), 'utf8'), /\| \*\*Meeting\*\* \| Standup: ServiceNow \/ Team \|/);
		assert.match(fs.readFileSync(path.join(r.folder, 'summary.md'), 'utf8'), /^# Standup: ServiceNow \/ Team\n\nDecisions/);
		assert.strictEqual(fs.existsSync(dir), false);
	});

	it('refuses an empty name and a recording still in progress', () => {
		const dir = recording('2026-12-09_0930', { state: 'recording' });
		assert.strictEqual(renameRecording(dir, '   ').ok, false);
		assert.strictEqual(renameRecording(dir, 'Live').ok, false);
		assert.strictEqual(fs.existsSync(dir), true);
	});

	it('does not overwrite a folder that already has that name', () => {
		recording('2026-12-09_0858 Sync', {});
		const dir = recording('2026-12-09_0858', {});
		assert.strictEqual(path.basename(renameRecording(dir, 'Sync').folder), '2026-12-09_0858 Sync (2)');
	});
});

describe('summarizeMissing', () => {
	it('summarizes only finished, recent recordings with a transcript and no summary, newest first', async () => {
		recording('a-has-summary', { summary: 'summary.md' });
		recording('b-live', { state: 'recording' });
		recording('c-short', { transcript: [{ text: 'x' }] });
		recording('d-old', { recordedAt: '2020-01-01T00:00:00Z' });
		recording('e-new', { recordedAt: new Date().toISOString() });
		recording('f-older', { recordedAt: new Date(Date.now() - 86400000).toISOString() });
		const seen = [];
		const n = await summarizeMissing(base, {}, { summarize: async (f) => (seen.push(path.basename(f)), { ok: f.endsWith('e-new') }) });
		assert.deepStrictEqual(seen, ['e-new', 'f-older']);
		assert.strictEqual(n, 1);
	});

	it('stops when told to (a new recording started)', async () => {
		recording('e-new', {});
		const n = await summarizeMissing(base, {}, { shouldStop: () => true, summarize: async () => ({ ok: true }) });
		assert.strictEqual(n, 0);
	});
});
