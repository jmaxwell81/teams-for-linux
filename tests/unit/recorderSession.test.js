'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildMarkdown } = require('../../app/plugins/recorder/markdown');
const { RecorderSession, sanitizeFileName } = require('../../app/plugins/recorder/session');
const { averageHash, hammingDistance } = require('../../app/plugins/recorder/imageHash');
const { msToTimestamp } = require('../../app/plugins/recorder/format');

const add = (index, author, text, extra = {}) => ({ op: 'add', index, entry: { elapsed: '00:01', timestamp: 1000, author, text, ...extra } });

describe('buildMarkdown', () => {
	const transcript = [
		{ elapsed: '00:05', timestamp: 5000, author: 'Ann', text: 'Hello' },
		{ elapsed: '00:09', timestamp: 9000, author: 'Bob', text: 'See link', source: 'chat' },
	];

	it('produces the timestamped transcript lines of the extension', () => {
		const md = buildMarkdown({ transcript, title: 'Weekly | Sync', duration: 125000, recordedAt: 0 });
		assert.match(md, /^# Teams Meeting Transcript/);
		assert.match(md, /\*\*\[00:05\]\*\* \*\*Ann:\*\* Hello/);
		assert.match(md, /\*\*\[00:09\]\*\* \[chat\] \*\*Bob:\*\* See link/);
		assert.match(md, /\| \*\*Duration\*\* \| 02:05 \|/);
		assert.match(md, /\| \*\*Participants\*\* \| Ann, Bob \|/);
		assert.match(md, /Weekly \\\| Sync/);
	});

	it('only shows screenshot rows when there are screenshots, and a summary when given', () => {
		assert.doesNotMatch(buildMarkdown({ transcript, duration: 0, recordedAt: 0 }), /Screenshots/);
		const md = buildMarkdown({ transcript, duration: 0, recordedAt: 0, shotCount: 3, screenshotIntervalSec: 5, summary: '- decided' });
		assert.match(md, /\*\*Screenshots\*\* \| 3/);
		assert.match(md, /every 5s/);
		assert.match(md, /## Summary\n\n- decided/);
	});

	it('does not count ASR rows as participants', () => {
		const md = buildMarkdown({ transcript: [{ elapsed: '00:01', timestamp: 1, author: 'Speaker', text: 'x', source: 'asr' }], duration: 0, recordedAt: 0 });
		assert.match(md, /\*\*Participants\*\* \| Unknown/);
		assert.match(md, /🎙/);
	});
});

describe('msToTimestamp', () => {
	it('formats minutes and hours', () => {
		assert.strictEqual(msToTimestamp(65000), '01:05');
		assert.strictEqual(msToTimestamp(3725000), '01:02:05');
		assert.strictEqual(msToTimestamp(undefined), '00:00');
	});
});

describe('RecorderSession on disk', () => {
	let base;
	beforeEach(() => { base = fs.mkdtempSync(path.join(os.tmpdir(), 'recorder-test-')); });
	afterEach(() => { fs.rmSync(base, { recursive: true, force: true }); });

	it('writes transcript.md and meta.json at every checkpoint, so a crash loses nothing', () => {
		const s = new RecorderSession({ baseDir: base, startTime: Date.now() - 1000 });
		s.apply(add(0, 'Ann', 'Hello there'));
		s.checkpoint();
		const meta = JSON.parse(fs.readFileSync(path.join(s.dir, 'meta.json'), 'utf8'));
		assert.strictEqual(meta.state, 'recording');
		assert.strictEqual(meta.transcript[0].text, 'Hello there');
		assert.match(fs.readFileSync(path.join(s.dir, 'transcript.md'), 'utf8'), /Hello there/);
		assert.deepStrictEqual(fs.readdirSync(s.dir).filter((f) => f.endsWith('.tmp')), []);
	});

	it('applies update events in place and rejects malformed events', () => {
		const s = new RecorderSession({ baseDir: base });
		assert.ok(s.apply(add(0, 'Ann', 'We should')));
		assert.ok(s.apply({ op: 'update', index: 0, entry: { elapsed: '00:02', timestamp: 2000, author: 'Ann', text: 'We should ship' } }));
		assert.strictEqual(s.transcript.length, 1);
		assert.strictEqual(s.transcript[0].text, 'We should ship');
		assert.ok(!s.apply({ op: 'add', entry: { text: 5, author: 'x' } }));
		assert.ok(!s.apply({ op: 'update', index: 9, entry: { elapsed: '', timestamp: 0, author: 'a', text: 'b' } }));
		assert.ok(!s.apply(null));
	});

	it('saves screenshots as screenshot-NNNN.jpg beside the transcript and lists them in meta.json', () => {
		const s = new RecorderSession({ baseDir: base });
		s.addShot(Buffer.from('a'), 5000);
		s.addShot(Buffer.from('b'), 10000);
		assert.ok(fs.existsSync(path.join(s.dir, 'screenshot-0001.jpg')));
		assert.ok(fs.existsSync(path.join(s.dir, 'screenshot-0002.jpg')));
		s.checkpoint();
		const meta = JSON.parse(fs.readFileSync(path.join(s.dir, 'meta.json'), 'utf8'));
		assert.deepStrictEqual(meta.shots.map((x) => [x.file, x.elapsed]), [['screenshot-0001.jpg', '00:05'], ['screenshot-0002.jpg', '00:10']]);
	});

	it('drops a screenshot that is byte-identical to one already saved', () => {
		const s = new RecorderSession({ baseDir: base });
		assert.ok(s.addShot(Buffer.from('a'), 1000));
		assert.strictEqual(s.addShot(Buffer.from('b'), 2000), 'screenshot-0002.jpg');
		assert.strictEqual(s.addShot(Buffer.from('a'), 3000), null);
		assert.strictEqual(s.shotCount, 2);
	});

	it('appends audio chunks incrementally', () => {
		const s = new RecorderSession({ baseDir: base });
		s.appendAudio(Buffer.from('ab'));
		s.appendAudio(Buffer.from('cd'));
		assert.strictEqual(fs.readFileSync(path.join(s.dir, 'audio.webm'), 'utf8'), 'abcd');
		s.checkpoint();
		assert.strictEqual(JSON.parse(fs.readFileSync(path.join(s.dir, 'meta.json'), 'utf8')).hasAudio, true);
	});

	it('finalize consolidates captions, keeps chat rows, marks the recording complete and names the folder after a late title', () => {
		const s = new RecorderSession({ baseDir: base, startTime: Date.now() - 60000 });
		s.apply(add(0, 'Ann', 'Hello world'));
		s.apply({ op: 'add', index: 1, entry: { elapsed: '00:02', timestamp: 2000, author: 'Ann', text: 'Hello world', source: 'chat' } });
		s.apply({ op: 'add', index: 2, entry: { elapsed: '00:03', timestamp: 3000, author: 'Ann', text: 'Hello world.' } });
		s.checkpoint();
		const early = s.dir;
		s.setTitle('Budget: review');
		const dir = s.finalize();
		assert.notStrictEqual(dir, early);
		assert.match(path.basename(dir), /^\d{4}-\d{2}-\d{2}_\d{4} Budget review$/);
		const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
		assert.strictEqual(meta.state, 'complete');
		assert.deepStrictEqual(meta.transcript.map((e) => e.source || 'caption'), ['caption', 'chat']);
	});

	it('finalize returns null and writes nothing when nothing was captured', () => {
		const s = new RecorderSession({ baseDir: base });
		assert.strictEqual(s.finalize(), null);
		assert.deepStrictEqual(fs.readdirSync(base), []);
	});

	it('never reuses an existing folder', () => {
		const t = Date.now();
		const a = new RecorderSession({ baseDir: base, startTime: t });
		const b = new RecorderSession({ baseDir: base, startTime: t });
		assert.notStrictEqual(a.open(), b.open());
	});
});

describe('sanitizeFileName', () => {
	it('strips path characters, control characters and reserved names', () => {
		assert.strictEqual(sanitizeFileName('a/b\\c:d*e?f"g<h>i|j'), 'a b c d e f g h i j');
		assert.strictEqual(sanitizeFileName('x\u0007y'), 'x y');
		assert.strictEqual(sanitizeFileName('CON'), '_CON');
		assert.strictEqual(sanitizeFileName('  ..name.. '), '..name');
		assert.strictEqual(sanitizeFileName('x'.repeat(100)).length, 60);
	});
});

describe('imageHash', () => {
	const flat = (v) => Buffer.alloc(8 * 8 * 4, v);
	it('identical pictures hash equal and different ones differ', () => {
		const half = Buffer.alloc(8 * 8 * 4, 0);
		for (let i = 0; i < 32; i++) half.fill(255, i * 4, i * 4 + 4);
		assert.strictEqual(hammingDistance(averageHash(half), averageHash(Buffer.from(half))), 0);
		const inverted = Buffer.alloc(half.length);
		for (let i = 0; i < half.length; i++) inverted[i] = 255 - half[i];
		assert.strictEqual(hammingDistance(averageHash(half), averageHash(inverted)), 64);
		assert.strictEqual(averageHash(flat(10)), averageHash(flat(10)));
	});
});

describe('RecorderSession notes', () => {
  it('saves pulled meeting notes as notes.md and flags them in meta.json', () => {
    const { RecorderSession } = require('../../app/plugins/recorder/session');
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-'));
    const session = new RecorderSession({ baseDir: base, settings: {} });
    session.addCaption?.({ author: 'Ann', text: 'hello', timestamp: Date.now() });
    session.open();
    session.setNotes('Agenda\n- ship it');
    session.checkpoint();
    const dir = fs.readdirSync(base)[0];
    assert.match(fs.readFileSync(path.join(base, dir, 'notes.md'), 'utf8'), /# Meeting notes\n\nAgenda\n- ship it/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(base, dir, 'meta.json'), 'utf8')).hasNotes, true);
    fs.rmSync(base, { recursive: true, force: true });
  });
});

describe('RecorderSession.removeShot', () => {
  it('removes a screenshot row, its file and its meta.shots entry, and keeps later file names unique', () => {
    const { RecorderSession } = require('../../app/plugins/recorder/session');
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rmshot-'));
    const session = new RecorderSession({ baseDir: base, settings: {} });
    const jpeg = (n) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from(String(n))]);
    session.addShot(jpeg(1), 1000, { inline: true });
    session.addShot(jpeg(2), 2000, { inline: true });
    const rows = session.merged().filter((e) => e.source === 'shot');
    assert.equal(rows.length, 2);
    assert.deepEqual(session.removeShot(rows[0].uid), { ok: true });
    assert.equal(fs.existsSync(path.join(session.dir, 'screenshot-0001.jpg')), false);
    assert.equal(session.merged().filter((e) => e.source === 'shot').length, 1);
    session.addShot(jpeg(3), 3000, { inline: true });
    assert.equal(fs.existsSync(path.join(session.dir, 'screenshot-0003.jpg')), true); // not a clash with 0002
    assert.equal(session.removeShot('nope').ok, false);
    fs.rmSync(base, { recursive: true, force: true });
  });
});

describe('notes in the transcript file', () => {
  it('puts the notes in transcript.md between the header and the transcript, for meetings and chats', () => {
    const { buildMarkdown } = require('../../app/plugins/recorder/markdown');
    const { buildChatMarkdown } = require('../../app/plugins/recorder/chatArchive');
    const meeting = buildMarkdown({ transcript: [], title: 'T', duration: 0, recordedAt: 0, notes: 'Agenda\n- ship it' });
    assert.match(meeting, /## Notes\n\nAgenda\n- ship it\n\n---\n\n## Transcript/);
    const chat = buildChatMarkdown({ title: 'C', entries: [], range: 'all', reachedTop: true, since: null, notes: 'Plan' });
    assert.match(chat, /## Notes\n\nPlan\n\n---/);
    assert.doesNotMatch(buildMarkdown({ transcript: [], title: 'T', duration: 0, recordedAt: 0 }), /## Notes/);
  });
});
