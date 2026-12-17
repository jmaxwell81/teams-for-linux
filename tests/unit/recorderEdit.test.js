'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const rec = (f) => path.join(__dirname, '..', '..', 'app', 'plugins', 'recorder', f);
const CaptionMerger = require(rec('captionMerger'));
const { RecorderSession, consolidateCaptions } = require(rec('session'));
const { cleanEditText, findEntry, newUid } = require(rec('edit'));
const { editInFinishedRecording } = require(rec('snap/store'));
const { windowRows } = require(rec('liveSnapshot'));

const OLD = 'We should ship on Frydae';
const NEW = 'We should ship on Friday.';
let base;
beforeEach(() => { base = fs.mkdtempSync(path.join(os.tmpdir(), 'recorder-edit-')); });
afterEach(() => { fs.rmSync(base, { recursive: true, force: true }); });

const readMeta = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
const both = (dir) => fs.readFileSync(path.join(dir, 'meta.json'), 'utf8') + fs.readFileSync(path.join(dir, 'transcript.md'), 'utf8');

/** A finished recording folder written the way the session writes it. */
function finishedFolder(name = 'rec', { legacy = false } = {}) {
	const s = new RecorderSession({ baseDir: base, startTime: Date.now() - 600000 });
	s.setTitle(name);
	const m = new CaptionMerger();
	for (const [i, [author, text]] of [['Ann', OLD], ['Bob', 'Sounds good to me']].entries()) {
		s.apply(m.ingest(author, text, 1000 * (i + 1)));
	}
	s.apply(m.addChat({ author: 'Ann', text: 'agenda here', source: 'chat', timestamp: 3000, elapsed: '00:03', id: 'c1' }));
	const dir = s.finalize();
	if (legacy) {
		const meta = readMeta(dir);
		for (const e of meta.transcript) delete e.uid;
		fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
	}
	return dir;
}

describe('stable row ids', () => {
	it('the merger gives captions and chat a uid, and the session keeps it through updates and meta.json', () => {
		const m = new CaptionMerger();
		const s = new RecorderSession({ baseDir: base });
		const add = m.ingest('Ann', 'We should', 1000);
		assert.match(add.entry.uid, /^[0-9a-f]{12}$/);
		s.apply(add);
		const upd = m.ingest('Ann', 'We should ship', 2000);
		assert.strictEqual(upd.entry.uid, add.entry.uid);
		s.apply(upd);
		const chat = m.addChat({ author: 'Bob', text: 'hi', source: 'chat', timestamp: 1500, elapsed: '00:01' });
		s.apply(chat);
		assert.deepStrictEqual(s.transcript.map((e) => e.uid), [add.entry.uid, chat.entry.uid]);
		assert.notStrictEqual(add.entry.uid, chat.entry.uid);
		s.checkpoint();
		assert.deepStrictEqual(readMeta(s.dir).transcript.map((e) => e.uid).sort(), [add.entry.uid, chat.entry.uid].sort());
	});

	it('speech-to-text and manual screenshot rows get one too', () => {
		const s = new RecorderSession({ baseDir: base, startTime: 1_000_000 });
		s.addAsr([{ elapsed: '00:05', timestamp: 5000, author: 'Speaker', text: 'hello', source: 'asr' }]);
		const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
		const shot = s.addManualShot(png, { caption: 'slide', timestamp: 9000 });
		assert.ok(shot.uid);
		const uids = s.merged().map((e) => e.uid);
		assert.ok(uids.every(Boolean));
		assert.strictEqual(new Set(uids).size, 2);
	});

	it('survives the final consolidation and reaches the live panel rows', () => {
		const m = new CaptionMerger();
		const s = new RecorderSession({ baseDir: base });
		const a = m.ingest('Ann', 'We should ship', 1000);
		s.apply(a);
		s.apply(m.ingest('Ann', 'We should ship on Friday', 2000));
		s.finalize();
		assert.strictEqual(s.transcript.length, 1);
		assert.strictEqual(s.transcript[0].uid, a.entry.uid);
		assert.strictEqual(windowRows(s.merged())[0].uid, a.entry.uid);
	});
});

describe('a corrected row is frozen', () => {
	it('the merger ignores a longer progressive caption and the original text sent again', () => {
		const m = new CaptionMerger();
		const s = new RecorderSession({ baseDir: base });
		const first = m.ingest('Ann', OLD, 1000);
		s.apply(first);
		assert.ok(m.correct(first.entry.uid, NEW));
		assert.strictEqual(m.ingest('Ann', OLD, 1500), null, 'the page re-sends the original');
		assert.strictEqual(m.ingest('Ann', `${OLD} and then we test`, 2000), null, 'a longer caption for the same utterance');
		assert.strictEqual(m.ingest('Ann', `${OLD} and then we test it`, 2500), null, 'and one more word');
		assert.strictEqual(m.ingest('Ann', OLD, 3000), null);
		assert.strictEqual(m.transcript.length, 1);
		assert.strictEqual(m.transcript[0].text, NEW);
		const other = m.ingest('Bob', 'Different speaker', 4000);
		assert.strictEqual(other.op, 'add');
	});

	it('even when the correction shares no words with what the page sends', () => {
		const m = new CaptionMerger();
		const first = m.ingest('Ann', 'the cat sat', 1000);
		m.correct(first.entry.uid, 'completely different words here');
		assert.strictEqual(m.ingest('Ann', 'the cat sat on the mat', 2000), null);
		assert.strictEqual(m.ingest('Ann', 'the cat sat on the mat today', 3000), null);
		assert.strictEqual(m.transcript.length, 1);
	});

	it('session.apply never lets an update overwrite the corrected text, and keeps the uid', () => {
		const s = new RecorderSession({ baseDir: base });
		s.apply({ op: 'add', index: 0, entry: { uid: 'u1', elapsed: '00:01', timestamp: 1000, author: 'Ann', text: OLD } });
		assert.ok(s.editEntry({ uid: 'u1', text: NEW }).ok);
		s.apply({ op: 'update', index: 0, entry: { elapsed: '00:01', timestamp: 1000, author: 'Ann', text: `${OLD} more` } });
		assert.deepStrictEqual([s.transcript[0].text, s.transcript[0].corrected, s.transcript[0].uid], [NEW, true, 'u1']);
	});

	it('consolidateCaptions keeps a corrected row as written and does not merge across it', () => {
		const rows = [
			{ uid: 'a', elapsed: '00:01', timestamp: 1000, author: 'Ann', text: 'we should ship on friday' },
			{ uid: 'b', elapsed: '00:02', timestamp: 2000, author: 'Ann', text: 'we should ship on', corrected: true },
			{ uid: 'c', elapsed: '00:03', timestamp: 3000, author: 'Ann', text: 'we should ship on friday' },
		];
		const out = consolidateCaptions(rows);
		assert.deepStrictEqual(out.map((e) => [e.uid, e.text, Boolean(e.corrected)]), [['a', 'we should ship on friday', false], ['b', 'we should ship on', true], ['c', 'we should ship on friday', false]]);
	});
});

describe('validation', () => {
	it('trims, refuses empty, too long and non-strings; a screenshot caption may be emptied', () => {
		assert.deepStrictEqual(cleanEditText('  Friday  '), { ok: true, text: 'Friday' });
		assert.strictEqual(cleanEditText('   ').ok, false);
		assert.strictEqual(cleanEditText('x'.repeat(20001)).ok, false);
		assert.strictEqual(cleanEditText('x'.repeat(20000)).ok, true);
		for (const bad of [undefined, null, 5, {}, ['a']]) assert.strictEqual(cleanEditText(bad).ok, false);
		assert.deepStrictEqual(cleanEditText('', { shot: true }), { ok: true, text: '' });
		assert.strictEqual(cleanEditText('x'.repeat(501), { shot: true }).ok, false);
		assert.strictEqual(cleanEditText('a\n**[00:01]** fake row').text, 'a\n **[00:01]** fake row', 'a typed line cannot look like a transcript row');
	});

	it('findEntry takes a uid, or an index whose text is still the expected one', () => {
		const rows = [{ uid: 'a', text: 'one' }, { text: 'two' }];
		assert.deepStrictEqual(findEntry(rows, { uid: 'a' }), { ok: true, index: 0 });
		assert.strictEqual(findEntry(rows, { uid: 'zz' }).ok, false);
		assert.deepStrictEqual(findEntry(rows, { index: 1, expected: 'two' }), { ok: true, index: 1 });
		assert.match(findEntry(rows, { index: 1, expected: 'changed' }).error, /changed/);
		assert.strictEqual(findEntry(rows, { index: 1 }).ok, false);
		assert.strictEqual(findEntry(rows, { index: 9, expected: 'x' }).ok, false);
		assert.ok(newUid() !== newUid());
	});
});

describe('editing a finished recording (snap/store)', () => {
	it('by uid: rewrites meta.json and transcript.md, the old words are gone from both, summary.md untouched', () => {
		const dir = finishedFolder();
		fs.writeFileSync(path.join(dir, 'summary.md'), `Shipping on ${OLD}`);
		const meta = readMeta(dir);
		const row = meta.transcript.find((e) => e.text === OLD);
		const done = editInFinishedRecording({ folder: dir, saveDir: base, uid: row.uid, text: ` ${NEW} ` });
		assert.strictEqual(done.ok, true);
		assert.deepStrictEqual([done.entry.text, done.entry.corrected, done.entry.uid], [NEW, true, row.uid]);
		const after = readMeta(dir);
		assert.strictEqual(after.transcript.find((e) => e.uid === row.uid).text, NEW);
		assert.deepStrictEqual(after.participants, meta.participants);
		assert.strictEqual(after.transcript.length, meta.transcript.length);
		assert.ok(!both(dir).includes(OLD));
		assert.match(fs.readFileSync(path.join(dir, 'transcript.md'), 'utf8'), /\*\*Ann:\*\* We should ship on Friday\./);
		assert.doesNotMatch(fs.readFileSync(path.join(dir, 'transcript.md'), 'utf8'), /corrected|✎/);
		assert.ok(fs.readFileSync(path.join(dir, 'summary.md'), 'utf8').includes(OLD), 'the summary is not regenerated');
		assert.deepStrictEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
	});

	it('a chat row can be edited too', () => {
		const dir = finishedFolder();
		const row = readMeta(dir).transcript.find((e) => e.source === 'chat');
		assert.ok(editInFinishedRecording({ folder: dir, saveDir: base, uid: row.uid, text: 'agenda there' }).ok);
		assert.match(fs.readFileSync(path.join(dir, 'transcript.md'), 'utf8'), /agenda there/);
	});

	it('legacy rows without a uid: index plus the expected text, and the row gets a uid', () => {
		const dir = finishedFolder('old', { legacy: true });
		const meta = readMeta(dir);
		const index = meta.transcript.findIndex((e) => e.text === OLD);
		const stale = editInFinishedRecording({ folder: dir, saveDir: base, index, expected: 'not the text', text: NEW });
		assert.deepStrictEqual([stale.ok, /changed/.test(stale.error)], [false, true]);
		assert.ok(both(dir).includes(OLD), 'a stale edit changes nothing');
		assert.strictEqual(editInFinishedRecording({ folder: dir, saveDir: base, index, text: NEW }).ok, false, 'no expected text, no edit');
		const done = editInFinishedRecording({ folder: dir, saveDir: base, index, expected: OLD, text: NEW });
		assert.strictEqual(done.ok, true);
		assert.ok(readMeta(dir).transcript[index].uid);
		assert.ok(!both(dir).includes(OLD));
	});

	it('refuses bad text, an unknown uid, a folder outside the save dir, a symlinked folder or file, a running recording and a chat archive', () => {
		const dir = finishedFolder();
		const uid = readMeta(dir).transcript[0].uid;
		for (const text of ['', '   ', 'x'.repeat(20001), 42]) assert.strictEqual(editInFinishedRecording({ folder: dir, saveDir: base, uid, text }).ok, false);
		assert.strictEqual(editInFinishedRecording({ folder: dir, saveDir: base, uid: 'nope', text: 'x' }).ok, false);

		const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'recorder-outside-'));
		fs.writeFileSync(path.join(outside, 'meta.json'), fs.readFileSync(path.join(dir, 'meta.json')));
		try {
			assert.strictEqual(editInFinishedRecording({ folder: outside, saveDir: base, uid, text: 'x' }).ok, false);
			assert.strictEqual(editInFinishedRecording({ folder: path.join(base, '..', path.basename(outside)), saveDir: base, uid, text: 'x' }).ok, false);
			fs.symlinkSync(outside, path.join(base, 'link'));
			assert.strictEqual(editInFinishedRecording({ folder: path.join(base, 'link'), saveDir: base, uid, text: 'x' }).ok, false, 'a link out of the save dir');
			assert.ok(!fs.readFileSync(path.join(outside, 'meta.json'), 'utf8').includes('"x"'));

			const linked = finishedFolder('linked');
			const real = path.join(outside, 'real.md');
			fs.writeFileSync(real, 'keep');
			fs.rmSync(path.join(linked, 'transcript.md'));
			fs.symlinkSync(real, path.join(linked, 'transcript.md'));
			assert.strictEqual(editInFinishedRecording({ folder: linked, saveDir: base, uid: readMeta(linked).transcript[0].uid, text: 'x' }).ok, false);
			assert.strictEqual(fs.readFileSync(real, 'utf8'), 'keep');
		} finally {
			fs.rmSync(outside, { recursive: true, force: true });
		}

		const running = finishedFolder('running');
		const rm = readMeta(running);
		fs.writeFileSync(path.join(running, 'meta.json'), JSON.stringify({ ...rm, state: 'recording' }));
		assert.match(editInFinishedRecording({ folder: running, saveDir: base, uid: rm.transcript[0].uid, text: 'x' }).error, /in progress/);

		const archive = finishedFolder('chat');
		const am = readMeta(archive);
		fs.writeFileSync(path.join(archive, 'meta.json'), JSON.stringify({ ...am, kind: 'chat' }));
		assert.match(editInFinishedRecording({ folder: archive, saveDir: base, uid: am.transcript[0].uid, text: 'x' }).error, /Chat archives/);
	});
});

describe('RecorderManager.editEntry', () => {
	const electronPath = require.resolve('electron');
	const managerPath = require.resolve('../../app/plugins/recorder/index');
	let ipc;
	let main;
	let manager;
	const emit = (channel, payload) => ipc.emit(channel, { sender: main }, payload);
	const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

	beforeEach(() => {
		ipc = new EventEmitter();
		ipc.handle = () => {};
		class Notification { static isSupported() { return false; } }
		require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: { globalShortcut: { register: () => true }, ipcMain: ipc, Notification } };
		main = new EventEmitter();
		main.id = 1;
		main.isDestroyed = () => false;
		main.send = () => {};
		delete require.cache[managerPath];
		const Manager = require(managerPath);
		manager = new Manager({ recorder: { enabled: true, saveDir: base, endGraceSec: 20 } }, { getMainWebContents: () => main, setTrayStatus: () => {} });
		manager.initialize();
	});
	afterEach(() => {
		delete require.cache[managerPath];
		delete require.cache[electronPath];
	});

	it('while recording: edits the row now on disk, ignores the page re-sending the original, and keeps the edit at the end', async () => {
		emit('plugin:recorder:register');
		manager.start();
		emit('plugin:recorder:captions', { rows: [{ author: 'Ann', text: OLD }, { author: 'Bob', text: 'Sounds good to me' }] });
		const live = manager.getLiveState();
		const row = live.rows.find((r) => r.text === OLD);
		assert.ok(row.uid);
		assert.strictEqual(manager.editEntry({ uid: row.uid, text: '   ' }).ok, false);
		assert.strictEqual(manager.editEntry({ uid: row.uid, text: 5 }).ok, false);
		const done = manager.editEntry({ uid: row.uid, text: NEW });
		assert.deepStrictEqual([done.ok, done.recording], [true, true]);
		const folder = manager.getLiveState().folder;
		assert.ok(!both(folder).includes(OLD), 'the original is in neither file');
		assert.ok(both(folder).includes(NEW));
		assert.strictEqual(manager.getLiveState().rows.find((r) => r.uid === row.uid).corrected, true);

		emit('plugin:recorder:captions', { rows: [{ author: 'Ann', text: OLD }] });
		emit('plugin:recorder:captions', { rows: [{ author: 'Ann', text: `${OLD} and then we test` }] });
		emit('plugin:recorder:captions', { rows: [{ author: 'Bob', text: 'Sounds good to me, thanks' }] });
		await manager.stop();
		const meta = readMeta(manager.getLastFolder());
		assert.deepStrictEqual(meta.transcript.filter((e) => e.author === 'Ann').map((e) => [e.text, e.corrected]), [[NEW, true]]);
		assert.ok(!both(manager.getLastFolder()).includes(OLD));
		assert.strictEqual(meta.transcript.find((e) => e.author === 'Bob').text, 'Sounds good to me, thanks');
	});

	it('after stopping: the live panel and the viewer edit the saved folder; the running folder is routed to the live session', async () => {
		emit('plugin:recorder:register');
		manager.start();
		emit('plugin:recorder:captions', { rows: [{ author: 'Ann', text: OLD }] });
		await manager.stop();
		const folder = manager.getLastFolder();
		const uid = manager.getLiveState().rows[0].uid;
		const done = manager.editEntry({ uid, text: NEW });
		assert.deepStrictEqual([done.ok, done.recording], [true, false]);
		assert.ok(!both(folder).includes(OLD));
		assert.strictEqual(manager.getLiveState().rows[0].text, NEW, 'the saved view follows');
		const viaViewer = manager.editEntry({ uid, text: 'Again.' }, { folder });
		assert.strictEqual(viaViewer.ok, true);
		assert.match(both(folder), /Again\./);
		assert.strictEqual(manager.editEntry({ uid, text: 'x' }, { folder: path.join(base, '..') }).ok, false);

		// A second recording is running: its folder is edited through the session, not rewritten under it.
		emit('plugin:recorder:register');
		manager.start();
		emit('plugin:recorder:captions', { rows: [{ author: 'Cy', text: 'second meeting words' }] });
		const live = manager.getLiveState();
		assert.strictEqual(manager.editEntry({ uid: live.rows[0].uid, text: 'second meeting words, fixed' }).ok, true);
		const running = manager.getLiveState().folder;
		assert.ok(running, 'the first edit wrote the folder');
		const result = manager.editEntry({ uid: live.rows[0].uid, text: 'second meeting fixed' }, { folder: running });
		assert.deepStrictEqual([result.ok, result.recording], [true, true]);
		assert.match(both(running), /second meeting fixed/);
		assert.strictEqual(readMeta(running).state, 'recording');
		assert.strictEqual(manager.editEntry({ uid, text: 'x' }, { folder }).ok, true, 'a different finished folder still goes to the store');
		await manager.stop();
		await sleep(5);
	});
});

describe('pages and channels (source level, no DOM here)', () => {
	const read = (...p) => fs.readFileSync(rec(path.join(...p)), 'utf8');

	it('the panel: pencil and double-click, Enter / Shift+Enter / Esc, no redraw of the edited row, marker, no innerHTML', () => {
		const js = read('live', 'panel.js');
		assert.match(js, /addEventListener\("dblclick"/);
		assert.match(js, /"edit-btn"/);
		assert.match(js, /e\.key === "Enter" && !e\.shiftKey/);
		assert.match(js, /e\.key === "Escape"/);
		assert.match(js, /e\.stopPropagation\(\)/);
		assert.match(js, /box\.insertBefore\(row\(r\), cur\)/, 'rows are redrawn around the edited one');
		assert.match(js, /api\.edit\(ed\.uid, value\)/);
		assert.match(js, /corrected by you/);
		assert.doesNotMatch(js, /innerHTML|insertAdjacentHTML/);
		assert.match(read('live', 'preload.js'), /edit: \(uid, text\) => ipcRenderer\.invoke\("plugin:recorder:local-live-edit"/);
		for (const channel of ['local-live-edit', 'local-live-delete-shot', 'local-live-vocabulary']) assert.match(read('livePanel.js'), new RegExp(`const CHANNELS = \\[[^\\]]*"plugin:recorder:${channel}"`));
	});

	it('the viewer: same interaction, patches data.meta, refocuses the Edit button, summary hint only with a summary', () => {
		const js = read('viewer', 'transcript.js');
		assert.match(js, /addEventListener\("dblclick"/);
		assert.match(js, /e\.key === "Enter" && !e\.shiftKey/);
		assert.match(js, /window\.recorderViewer\.editEntry\(req\)/);
		assert.match(js, /Object\.assign\(ed\.entry, \{ text: res\.entry\.text, corrected: true/);
		assert.match(js, /\$\("edit-note"\)\.hidden = !S\.data\.summary/);
		assert.match(js, /filterTranscript\(\);\n/);
		assert.match(js, /\.e-edit"\)\?\.focus\(\)/);
		assert.match(read('viewer', 'viewer.html'), /id="edit-note"[^>]*hidden>Line corrected\. Summary not updated\./);
		assert.match(read('viewer', 'viewerPreload.js'), /"plugin:recorder:local-viewer-edit-entry"/);
		assert.match(read('viewerWindow.js'), /"plugin:recorder:local-viewer-edit-entry", \(event, req\) => \{\n\s+if \(!fromViewer\(event\)/);
	});
});
