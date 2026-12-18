'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { RecorderSession, consolidateCaptions } = require('../../app/plugins/recorder/session');
const { buildMarkdown } = require('../../app/plugins/recorder/markdown');
const { windowRows } = require('../../app/plugins/recorder/liveSnapshot');
const { sniffImage, checkImage, MAX_IMAGE_BYTES } = require('../../app/plugins/recorder/snap/image');
const { shotEntry, nextManualName } = require('../../app/plugins/recorder/snap/entry');
const { parsePresets, selectionToPixels, clampRect, displayRectInDesktop } = require('../../app/plugins/recorder/snap/geometry');
const { chooseBackends, commandFor, grabWithTool, grabFirst } = require('../../app/plugins/recorder/snap/backends');
const { addToFinishedRecording } = require('../../app/plugins/recorder/snap/store');
const { validSelection } = require('../../app/plugins/recorder/snap/pickerWindow');
const { loadFolderData } = require('../../app/plugins/recorder/viewerWindow.js');

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest-of-png')]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]);

let base;
beforeEach(() => { base = fs.mkdtempSync(path.join(os.tmpdir(), 'recorder-snap-')); });
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

describe('image checks', () => {
	it('sniffs the type from the bytes, never the name', () => {
		assert.strictEqual(sniffImage(PNG).ext, 'png');
		assert.strictEqual(sniffImage(JPG).ext, 'jpg');
		assert.strictEqual(sniffImage(WEBP).ext, 'webp');
		assert.strictEqual(sniffImage(new Uint8Array(PNG)).ext, 'png');
		assert.strictEqual(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
		assert.strictEqual(sniffImage(Buffer.alloc(4)), null);
	});
	it('rejects empty, unknown and oversize images', () => {
		assert.strictEqual(checkImage(Buffer.alloc(0)).ok, false);
		assert.match(checkImage(Buffer.from('GIF89a......')).error, /PNG, JPEG and WebP/);
		assert.match(checkImage(Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES)])).error, /25 MB/);
		assert.deepStrictEqual(checkImage(PNG), { ok: true, type: 'png', ext: 'png' });
	});
});

describe('manual screenshot rows', () => {
	it('names files after the highest number taken and builds the row', () => {
		assert.strictEqual(nextManualName([], 'png'), 'manual-0001.png');
		assert.strictEqual(nextManualName(['manual-0003.jpg', 'transcript.md', 'manual-0001.png'], 'png'), 'manual-0004.png');
		const e = shotEntry({ file: 'manual-0001.png', caption: '  the\n  plan ', timestamp: 751234.6 });
		assert.match(e.uid, /^[0-9a-f]{12}$/, 'every row carries a stable id');
		delete e.uid;
		assert.deepStrictEqual(e, { elapsed: '12:31', timestamp: 751235, author: 'Screenshot', text: 'the plan', source: 'shot', images: [{ file: 'manual-0001.png', alt: 'Screenshot' }] });
	});

	it('renders as a relative inline image under the entry line, with the caption as text', () => {
		const md = buildMarkdown({ transcript: [{ elapsed: '00:05', timestamp: 5000, author: 'Ann', text: 'Hi' }, shotEntry({ file: 'manual-0001.png', caption: 'Roadmap', timestamp: 751000 })], title: 'T', duration: 900000, recordedAt: 0 });
		assert.match(md, /\*\*\[12:31\]\*\* 📷 \*\*Screenshot:\*\* Roadmap\n\n!\[Screenshot 12:31\]\(manual-0001\.png\)\n/);
		assert.match(md, /\| \*\*Participants\*\* \| Ann \|/, 'the Screenshot author is not a participant');
	});

	it('session.addManualShot writes the file, keeps rows in time order, survives consolidation and a checkpoint', () => {
		const s = new RecorderSession({ baseDir: base, startTime: 1_000_000 });
		s.apply({ op: 'add', index: 0, entry: { elapsed: '00:10', timestamp: 10000, author: 'Ann', text: 'first' } });
		s.apply({ op: 'add', index: 1, entry: { elapsed: '00:30', timestamp: 30000, author: 'Ann', text: 'later' } });
		const a = s.addManualShot(PNG, { caption: 'A', timestamp: 20000 });
		const b = s.addManualShot(PNG, { timestamp: 40000 }); // the same picture twice is kept twice
		assert.deepStrictEqual([a.images[0].file, b.images[0].file], ['manual-0001.png', 'manual-0002.png']);
		assert.deepStrictEqual(s.merged().map((e) => e.text), ['first', 'A', 'later', '']);
		assert.strictEqual(s.transcript.length, 2, 'caption rows (and their merger indices) are untouched');
		assert.throws(() => s.addManualShot(Buffer.from('nope nope nope')), /PNG, JPEG and WebP/);
		const dir = s.finalize();
		assert.ok(fs.existsSync(path.join(dir, 'manual-0001.png')) && fs.existsSync(path.join(dir, 'manual-0002.png')));
		const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
		assert.deepStrictEqual(meta.transcript.map((e) => e.source || 'caption'), ['caption', 'shot', 'caption', 'shot']);
		assert.deepStrictEqual(meta.participants, ['Ann']);
		assert.match(fs.readFileSync(path.join(dir, 'transcript.md'), 'utf8'), /!\[Screenshot 00:20\]\(manual-0001\.png\)/);
		assert.strictEqual(consolidateCaptions([a, b]).length, 2);
	});

	it('a recording with only an image is still written', () => {
		const s = new RecorderSession({ baseDir: base });
		s.addManualShot(PNG);
		assert.ok(s.finalize());
	});

	it('shows in the live rows and the summary prompt', () => {
		const rows = windowRows([shotEntry({ file: 'manual-0001.png', caption: 'Plan', timestamp: 5000 })]);
		assert.deepStrictEqual(rows.map((r) => [r.source, r.author, r.text]), [['shot', 'Screenshot', 'Plan']]);
	});

	it('the viewer gets file URLs for manual images only when the name is one of ours', () => {
		const s = new RecorderSession({ baseDir: base });
		s.addManualShot(PNG, { timestamp: 1000 });
		const dir = s.finalize();
		const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
		meta.transcript.push({ elapsed: '00:02', timestamp: 2000, author: 'X', text: '', images: [{ file: '../../etc/passwd' }, { file: 'manual-0009.png' }] });
		fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta));
		const urls = loadFolderData(dir).meta.transcript.flatMap((e) => (e.images ?? []).map((i) => i.url ?? null));
		assert.strictEqual(urls.length, 3);
		assert.match(urls[0], /^file:\/\/.*manual-0001\.png(\?v=\d+)?$/);
		assert.deepStrictEqual(urls.slice(1), [null, null]);
	});
});

describe('adding to a finished recording', () => {
	function finished(extra = {}) {
		const s = new RecorderSession({ baseDir: base, startTime: Date.now() - 3_600_000 });
		s.apply({ op: 'add', index: 0, entry: { elapsed: '00:10', timestamp: 10000, author: 'Ann', text: 'hello' } });
		s.setTitle('Weekly');
		const dir = s.finalize();
		if (Object.keys(extra).length) {
			const meta = { ...JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')), ...extra };
			fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta));
		}
		return dir;
	}

	it('appends the row after the meeting, rewrites meta.json and transcript.md, keeps what was there', () => {
		const dir = finished();
		const before = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
		const r = addToFinishedRecording({ folder: dir, saveDir: base, buffer: PNG, caption: 'Late', now: before.startTime + 3_700_000 });
		assert.strictEqual(r.ok, true);
		assert.strictEqual(r.entry.elapsed, '01:01:40');
		const after = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
		assert.deepStrictEqual(after.transcript.map((e) => e.text), ['hello', 'Late']);
		assert.deepStrictEqual({ ...after, transcript: null }, { ...before, transcript: null }, 'nothing else in meta.json changes');
		assert.match(fs.readFileSync(path.join(dir, 'transcript.md'), 'utf8'), /\*\*\[01:01:40\]\*\* 📷 \*\*Screenshot:\*\* Late\n\n!\[Screenshot 01:01:40\]\(manual-0001\.png\)/);
		assert.ok(fs.readFileSync(path.join(dir, 'manual-0001.png')).equals(PNG));
		const second = addToFinishedRecording({ folder: dir, saveDir: base, buffer: JPG, now: before.startTime + 3_800_000 });
		assert.strictEqual(second.file, 'manual-0002.jpg');
	});

	it('refuses a folder outside the save dir, a path escape, a running recording, a chat archive and a bad image', () => {
		const dir = finished();
		const other = fs.mkdtempSync(path.join(os.tmpdir(), 'elsewhere-'));
		try {
			assert.strictEqual(addToFinishedRecording({ folder: other, saveDir: base, buffer: PNG }).ok, false);
			assert.strictEqual(addToFinishedRecording({ folder: path.join(dir, '..', '..'), saveDir: base, buffer: PNG }).ok, false);
			assert.strictEqual(addToFinishedRecording({ folder: base, saveDir: base, buffer: PNG }).ok, false);
			assert.strictEqual(addToFinishedRecording({ folder: dir, saveDir: base, buffer: Buffer.from('not an image at all') }).ok, false);
			const link = path.join(base, 'link');
			fs.symlinkSync(other, link);
			assert.strictEqual(addToFinishedRecording({ folder: link, saveDir: base, buffer: PNG }).ok, false, 'a symlink out of the save dir');
		} finally {
			fs.rmSync(other, { recursive: true, force: true });
		}
		const running = finished({ state: 'recording' });
		assert.match(addToFinishedRecording({ folder: running, saveDir: base, buffer: PNG }).error, /in progress/);
		const chat = finished({ kind: 'chat' });
		assert.match(addToFinishedRecording({ folder: chat, saveDir: base, buffer: PNG }).error, /chat archives/);
	});
});

describe('presets and selection mapping', () => {
	it('parses WxH presets, drops bad ones and falls back to the defaults', () => {
		assert.deepStrictEqual(parsePresets(['1920x1080', ' 640 X 480 ', '10x10', '9000x600', 'abc', '1920x1080']).map((p) => p.label), ['1920x1080', '640x480']);
		assert.deepStrictEqual(parsePresets([]).map((p) => p.label), ['1280x720', '1024x768', '800x600']);
		assert.strictEqual(parsePresets('1280x720').length, 3);
		assert.strictEqual(parsePresets(Array.from({ length: 20 }, (_, i) => `${100 + i}x${100 + i}`)).length, 9);
	});

	it('maps window DIP to image pixels with the scale factor, and clamps', () => {
		const size = { width: 3840, height: 2160 };
		const view = { width: 1920, height: 1080 };
		assert.deepStrictEqual(selectionToPixels({ x: 100, y: 50, width: 200, height: 100 }, view, size), { x: 200, y: 100, width: 400, height: 200 });
		assert.deepStrictEqual(selectionToPixels({ x: 1800, y: 1000, width: 300, height: 300 }, view, size), { x: 3240, y: 1560, width: 600, height: 600 }, 'slides back inside');
		// fractional scale 1.5
		assert.deepStrictEqual(selectionToPixels({ x: 10, y: 10, width: 100, height: 40 }, { width: 1280, height: 720 }, { width: 1920, height: 1080 }), { x: 15, y: 15, width: 150, height: 60 });
		assert.strictEqual(selectionToPixels(null, view, size), null);
		assert.strictEqual(selectionToPixels({ x: 0, y: 0, width: 5, height: 5 }, { width: 0, height: 0 }, size), null);
	});

	it('keeps a preset at its exact pixel size, centred where it was placed', () => {
		const sel = { x: 100, y: 100, width: 640, height: 360, preset: { width: 1280, height: 720 } };
		assert.deepStrictEqual(selectionToPixels(sel, { width: 1920, height: 1080 }, { width: 3840, height: 2160 }), { x: 200, y: 200, width: 1280, height: 720 });
		assert.deepStrictEqual(selectionToPixels({ ...sel, x: 0, y: 0 }, { width: 1920, height: 1080 }, { width: 3840, height: 2160 }), { x: 0, y: 0, width: 1280, height: 720 });
	});

	it('clamps a rect into the image and rejects nonsense', () => {
		assert.deepStrictEqual(clampRect({ x: -50, y: 900, width: 100, height: 300 }, { width: 800, height: 1000 }), { x: 0, y: 700, width: 100, height: 300 });
		assert.deepStrictEqual(clampRect({ x: 0, y: 0, width: 5000, height: 5000 }, { width: 800, height: 600 }), { x: 0, y: 0, width: 800, height: 600 });
		assert.strictEqual(clampRect({ x: NaN, y: 0, width: 1, height: 1 }, { width: 10, height: 10 }), null);
	});

	it('finds a display inside a whole-desktop grab', () => {
		const displays = [{ x: 0, y: 0, width: 1920, height: 1080 }, { x: 1920, y: 0, width: 1280, height: 1024 }];
		assert.deepStrictEqual(displayRectInDesktop(displays[1], displays, { width: 3200, height: 1080 }), { x: 1920, y: 0, width: 1280, height: 1024 });
	});

	it('checks what the picker page sends', () => {
		const presets = parsePresets(['1280x720']);
		const ok = validSelection({ x: 1, y: 2, width: 3, height: 4, viewport: { width: 100, height: 50 }, preset: { width: 1280, height: 720 } }, presets);
		assert.deepStrictEqual(ok.preset, { width: 1280, height: 720 });
		assert.strictEqual(validSelection({ x: 1, y: 2, width: 3, height: 4, viewport: { width: 100, height: 50 }, preset: { width: 5, height: 5 } }, presets).preset, undefined);
		assert.strictEqual(validSelection({ x: 1, y: 2, width: 0, height: 4, viewport: { width: 100, height: 50 } }, presets), null);
		assert.strictEqual(validSelection({ x: 1, y: 2, width: 3, height: 4 }, presets), null);
		assert.strictEqual(validSelection({ x: '1', y: 2, width: 3, height: 4, viewport: { width: 1, height: 1 } }, presets), null);
	});
});

describe('screen grab backends', () => {
	it('picks the chain from the platform, session and setting', () => {
		const wl = { XDG_SESSION_TYPE: 'wayland' };
		assert.deepStrictEqual(chooseBackends({ platform: 'linux', env: { ...wl, XDG_CURRENT_DESKTOP: 'KDE' } }), ['kwin', 'spectacle', 'grim', 'electron']);
		assert.deepStrictEqual(chooseBackends({ platform: 'linux', env: { ...wl, XDG_CURRENT_DESKTOP: 'sway' } }), ['grim', 'spectacle', 'electron']);
		assert.deepStrictEqual(chooseBackends({ platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-0' } })[0], 'grim');
		assert.deepStrictEqual(chooseBackends({ platform: 'linux', env: { XDG_SESSION_TYPE: 'x11' } }), ['import', 'electron']);
		assert.deepStrictEqual(chooseBackends({ platform: 'win32', env: {} }), ['electron']);
		assert.deepStrictEqual(chooseBackends({ platform: 'darwin', env: {}, setting: 'auto' }), ['electron']);
		assert.deepStrictEqual(chooseBackends({ platform: 'linux', env: wl, setting: 'grim' }), ['grim']);
		assert.deepStrictEqual(chooseBackends({ platform: 'linux', env: wl, setting: 'bogus' })[0], 'grim');
	});

	it('builds argument lists without a shell', () => {
		const out = '/t/x.png';
		assert.deepStrictEqual(commandFor('grim', { out, bounds: { x: 1920.2, y: -10, width: 2560, height: 1440 } }), { cmd: 'grim', args: ['-g', '1920,-10 2560x1440', '-t', 'png', out] });
		assert.deepStrictEqual(commandFor('spectacle', { out }), { cmd: 'spectacle', args: ['-b', '-n', '-m', '-o', out] });
		assert.deepStrictEqual(commandFor('import', { out }), { cmd: 'import', args: ['-window', 'root', out] });
		assert.strictEqual(commandFor('electron', { out }), null);
	});

	it('runs the tool with a timeout, reads the file and removes it (injected execFile)', async () => {
		let call;
		const execFile = (cmd, args, opts, cb) => { call = { cmd, args, opts }; fs.writeFileSync(args.at(-1), PNG); cb(null); };
		const png = await grabWithTool('spectacle', { execFile, tmpDir: base, bounds: {} });
		assert.ok(png.equals(PNG));
		assert.strictEqual(call.cmd, 'spectacle');
		assert.strictEqual(call.opts.timeout, 10000);
		assert.deepStrictEqual(fs.readdirSync(base), [], 'temp file removed');
	});

	it('reports a missing tool, a timeout and an empty file; and falls through the chain', async () => {
		const failing = (code, killed) => (cmd, args, opts, cb) => cb(Object.assign(new Error('x'), { code, killed }));
		await assert.rejects(grabWithTool('grim', { execFile: failing('ENOENT'), tmpDir: base, bounds: {} }), /grim is not installed/);
		await assert.rejects(grabWithTool('grim', { execFile: failing(1, true), tmpDir: base, bounds: {} }), /timed out/);
		await assert.rejects(grabWithTool('grim', { execFile: (c, a, o, cb) => { fs.writeFileSync(a.at(-1), ''); cb(null); }, tmpDir: base, bounds: {} }), /empty/);
		await assert.rejects(grabWithTool('grim', { execFile: (c, a, o, cb) => cb(null), tmpDir: base, bounds: {} }));
		assert.deepStrictEqual(fs.readdirSync(base), []);
		const tried = [];
		const got = await grabFirst(['grim', 'spectacle', 'electron'], async (n) => { tried.push(n); if (n !== 'electron') throw new Error(`${n} down`); return PNG; });
		assert.deepStrictEqual([got.backend, tried], ['electron', ['grim', 'spectacle', 'electron']]);
		await assert.rejects(grabFirst(['grim', 'electron'], async (n) => { throw new Error(`${n} down`); }), /grim: grim down; electron: electron down/);
	});
});

describe('summary lines', () => {
	it('mention a screenshot and its caption, and never invent a participant', async () => {
		const { catchUp } = require('../../app/plugins/recorder/summarizer');
		let sent;
		const fetchFn = async (url, init) => { sent = JSON.parse(init.body); return { ok: true, json: async () => ({ choices: [{ message: { content: '- ok' } }] }) }; };
		await catchUp([{ elapsed: '00:05', author: 'Ann', text: 'hi' }, shotEntry({ file: 'manual-0001.png', caption: 'Roadmap slide', timestamp: 6000 }), shotEntry({ file: 'manual-0002.png', timestamp: 7000 })], { provider: 'openai', endpoint: 'http://localhost:1' }, 60, { fetchFn });
		const prompt = JSON.stringify(sent);
		assert.match(prompt, /\[00:06\] \(screenshot: Roadmap slide\)/);
		assert.match(prompt, /\[00:07\] \(screenshot\)/);
		assert.doesNotMatch(prompt, /Screenshot:/);
	});
});

describe('RecorderManager.addManualShot', () => {
	const { EventEmitter } = require('node:events');
	const electronPath = require.resolve('electron');
	const managerPath = require.resolve('../../app/plugins/recorder/index');
	let manager;
	beforeEach(() => {
		require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: { globalShortcut: { register: () => true }, ipcMain: new EventEmitter(), Notification: class { static isSupported() { return false; } } } };
		delete require.cache[managerPath];
		const Manager = require(managerPath);
		manager = new Manager({ recorder: { enabled: true, saveDir: base } }, {});
	});
	afterEach(() => {
		delete require.cache[managerPath];
		delete require.cache[electronPath];
	});

	it('says so when there is no recording at all', () => {
		assert.match(manager.addManualShot(PNG).error, /No recording/);
	});

	it('goes into the running recording at the elapsed time and is on disk at once', () => {
		assert.strictEqual(manager.start(), true);
		const r = manager.addManualShot(PNG, { caption: 'Now' });
		assert.strictEqual(r.ok, true);
		assert.strictEqual(r.recording, true);
		assert.ok(fs.existsSync(path.join(r.folder, 'manual-0001.png')));
		assert.match(fs.readFileSync(path.join(r.folder, 'transcript.md'), 'utf8'), /!\[Screenshot [\d:]+\]\(manual-0001\.png\)/);
		assert.strictEqual(manager.getLiveState().rows.at(-1).source, 'shot');
		assert.strictEqual(manager.addManualShot(Buffer.from('junk junk junk junk')).ok, false);
	});

	it('goes into the last finished recording after stopping, and into a named folder while another one records', async () => {
		manager.start();
		manager.addManualShot(PNG);
		const folder = manager.getLiveState().folder;
		await manager.stop();
		const r = manager.addManualShot(JPG, { caption: 'After' });
		assert.deepStrictEqual([r.ok, r.recording, r.folder], [true, false, folder]);
		assert.ok(fs.existsSync(path.join(folder, 'manual-0002.jpg')));
		assert.strictEqual(manager.getLiveState().rows.at(-1).text, 'After');
		const other = path.join(base, 'elsewhere');
		fs.mkdirSync(other);
		assert.strictEqual(manager.addManualShot(PNG, { folder: other }).ok, false);
	});
});
