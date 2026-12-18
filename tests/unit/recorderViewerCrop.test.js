'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crop = require('../../app/plugins/recorder/viewerCrop');
const G = require('../../app/plugins/recorder/viewer/cropGeometry');

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
const WEBP = Buffer.from('RIFF0000WEBP');

// A fake image: the bytes are a real magic number followed by "WxH", so nativeImage is not needed in node:test.
const fake = (head, w, h) => Buffer.concat([head, Buffer.from(`|${w}x${h}`)]);
const size = (buf) => (/\|(\d+)x(\d+)$/.exec(buf.toString('latin1')) || []).slice(1).map(Number);
function makeFake(w, h, head) {
	return {
		isEmpty: () => false,
		getSize: () => ({ width: w, height: h }),
		crop: (r) => makeFake(r.width, r.height, head),
		toPNG: () => fake(PNG, w, h),
		toJPEG: (q) => (q === 92 ? fake(JPG, w, h) : Buffer.alloc(0)),
	};
}
const createFromBuffer = (buf) => {
	const [w, h] = size(buf);
	return w ? makeFake(w, h, buf) : { isEmpty: () => true };
};

function recording(files) {
	const saveDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crop-'));
	const folder = path.join(saveDir, 'rec');
	fs.mkdirSync(folder);
	const transcript = files.map(({ file, ms, auto, buf, ocr }, i) => {
		fs.writeFileSync(path.join(folder, file), buf);
		return { uid: `u${i}`, source: 'shot', auto, author: 'Screenshot', text: '', elapsed: '00:0' + i, timestamp: ms, images: [{ file }], ...(ocr ? { ocr } : {}) };
	});
	fs.writeFileSync(path.join(folder, 'meta.json'), JSON.stringify({ title: 'T', recordedAt: '2026-01-01T00:00:00Z', startTime: 1, duration: 9000, state: 'done', shots: [], transcript }));
	return { saveDir, folder };
}
const readMeta = (folder) => JSON.parse(fs.readFileSync(path.join(folder, 'meta.json'), 'utf8'));
const IMGS = [
	{ file: 'screenshot-0001.jpg', ms: 1000, auto: true, buf: fake(JPG, 960, 600), ocr: 'old text' },
	{ file: 'screenshot-0002.png', ms: 5000, auto: true, buf: fake(PNG, 960, 600) },
	{ file: 'manual-0001.png', ms: 9000, buf: fake(PNG, 1920, 1080), ocr: 'manual text' },
];

describe('crop rectangle', () => {
	it('validates fractions', () => {
		assert.ok(crop.validateRect({ x: 0, y: 0, w: 1, h: 1 }).ok);
		assert.ok(crop.validateRect({ x: 0.5, y: 0.25, w: 0.5, h: 0.75 }).ok);
		for (const bad of [null, {}, { x: -0.1, y: 0, w: 1, h: 1 }, { x: 0.5, y: 0, w: 0.6, h: 1 }, { x: 0, y: 0, w: 0.04, h: 1 }, { x: 0, y: 0, w: 1, h: 0.049 }, { x: 0, y: 0, w: NaN, h: 1 }, { x: '0', y: 0, w: 1, h: 1 }]) {
			assert.equal(crop.validateRect(bad).ok, false, JSON.stringify(bad));
		}
	});
	it('rounds and clamps to pixels', () => {
		assert.deepEqual(crop.fractionToPixelRect({ x: 0, y: 0, w: 1, h: 1 }, 960, 600), { x: 0, y: 0, width: 960, height: 600 });
		assert.deepEqual(crop.fractionToPixelRect({ x: 0.1, y: 0.5, w: 0.5, h: 0.5 }, 333, 101), { x: 33, y: 51, width: 167, height: 50 });
		assert.deepEqual(crop.fractionToPixelRect({ x: 0.999, y: 0.999, w: 0.05, h: 0.05 }, 10, 10), { x: 9, y: 9, width: 1, height: 1 });
	});
	it('the dialog geometry agrees with the main process', () => {
		for (const r of [{ x: 0.1, y: 0.5, w: 0.5, h: 0.5 }, { x: 0.333, y: 0.07, w: 0.61, h: 0.9 }]) {
			const a = crop.fractionToPixelRect(r, 777, 431);
			assert.deepEqual(G.resultSize(r, 777, 431), { width: a.width, height: a.height });
		}
	});
	it('moves and resizes inside the image, never below 5%', () => {
		const r = { x: 0.2, y: 0.2, w: 0.5, h: 0.5 };
		assert.deepEqual(G.moveRect(r, 5, -5), { x: 0.5, y: 0, w: 0.5, h: 0.5 });
		const big = G.resizeRect(r, 'se', 5, 5);
		assert.deepEqual([big.x, big.y, big.w + big.x, big.h + big.y], [0.2, 0.2, 1, 1]);
		const small = G.resizeRect(r, 'nw', 5, 5);
		assert.ok(Math.abs(small.w - G.MIN) < 1e-9 && Math.abs(small.h - G.MIN) < 1e-9);
		assert.ok(G.setField(r, 'w', 9).w <= 0.8 + 1e-9);
		assert.equal(G.setField(r, 'x', 'abc'), r);
		for (const p of Object.values(G.PRESETS)) assert.ok(crop.validateRect(p).ok);
	});
});

describe('scope', () => {
	const meta = { transcript: [
		{ source: 'shot', auto: true, timestamp: 1000, elapsed: '00:01', images: [{ file: 'screenshot-0001.jpg' }] },
		{ source: 'shot', timestamp: 3000, elapsed: '00:03', images: [{ file: 'manual-0001.png' }] },
		{ source: 'chat', timestamp: 4000, text: 'x' },
		{ source: 'shot', auto: true, timestamp: 8000, elapsed: '00:08', images: [{ file: 'screenshot-0002.png' }] },
		{ source: 'shot', timestamp: 9000, images: [{ file: '../evil.png' }] },
	] };
	const images = crop.listCropImages(meta);
	const files = (req) => crop.selectScope(images, req).files;
	it('lists only valid screenshot rows, in time order, with their kind', () => {
		assert.deepEqual(images.map((i) => [i.file, i.kind]), [['screenshot-0001.jpg', 'timed'], ['manual-0001.png', 'manual'], ['screenshot-0002.png', 'timed']]);
	});
	it('selects by kind, selection and time', () => {
		assert.equal(files({ scope: 'all' }).length, 3);
		assert.deepEqual(files({ scope: 'timed' }), ['screenshot-0001.jpg', 'screenshot-0002.png']);
		assert.deepEqual(files({ scope: 'manual' }), ['manual-0001.png']);
		assert.deepEqual(files({ scope: 'selected', files: ['screenshot-0002.png', 'nope.png', 7] }), ['screenshot-0002.png']);
		assert.deepEqual(files({ scope: 'time', fromMs: 2000, toMs: 8000 }), ['manual-0001.png', 'screenshot-0002.png']);
		assert.deepEqual(files({ scope: 'time', fromMs: null, toMs: 1000 }), ['screenshot-0001.jpg']);
		assert.equal(crop.selectScope(images, { scope: 'time', fromMs: -1 }).ok, false);
		assert.equal(crop.selectScope(images, { scope: 'bogus' }).ok, false);
	});
});

describe('files', () => {
	it('resolves only plain names of regular files, never links or traversal', () => {
		const { folder } = recording(IMGS);
		fs.symlinkSync(path.join(folder, 'manual-0001.png'), path.join(folder, 'manual-0002.png'));
		fs.writeFileSync(path.join(folder, 'notes.png'), 'x');
		assert.ok(crop.resolveImagePath(folder, 'manual-0001.png'));
		for (const bad of ['manual-0002.png', '../meta.json', '../rec/manual-0001.png', 'sub/manual-0001.png', 'notes.png', 'screenshot-0009.png', 5, '']) assert.equal(crop.resolveImagePath(folder, bad), null, String(bad));
	});
	it('refuses a file over the size cap and an originals link', () => {
		const { folder } = recording(IMGS);
		fs.truncateSync(path.join(folder, 'manual-0001.png'), 26 * 1024 * 1024);
		assert.equal(crop.resolveImagePath(folder, 'manual-0001.png'), null);
		const other = fs.mkdtempSync(path.join(os.tmpdir(), 'crop-o-'));
		fs.symlinkSync(other, path.join(folder, 'originals'));
		assert.throws(() => crop.backupOnce(folder, 'screenshot-0001.jpg', path.join(folder, 'screenshot-0001.jpg')));
		assert.deepEqual(crop.listBackups(folder), []);
	});
	it('backs up once and never overwrites a backup', () => {
		const { folder } = recording(IMGS);
		const src = path.join(folder, 'manual-0001.png');
		assert.equal(crop.backupOnce(folder, 'manual-0001.png', src), true);
		fs.writeFileSync(src, 'changed');
		assert.equal(crop.backupOnce(folder, 'manual-0001.png', src), false);
		assert.deepEqual(fs.readFileSync(path.join(folder, 'originals', 'manual-0001.png')), fake(PNG, 1920, 1080));
	});
	it('bounds the crop log to the newest 20', () => {
		let log;
		for (let i = 0; i < 25; i++) log = crop.boundCropLog(log, { at: String(i), files: [`f${i}`] });
		assert.equal(log.length, 20);
		assert.equal(log[0].at, '5');
		assert.deepEqual(crop.trimCropLog([{ files: ['a', 'b'] }, { files: ['a'] }], ['a']), [{ files: ['b'] }]);
	});
});

describe('applyCrop and restoreOriginals', () => {
	it('crops the scope in the file format, keeps names, backs up, clears ocr, logs and rewrites transcript.md', async () => {
		const { saveDir, folder } = recording(IMGS);
		const rect = { x: 0, y: 0.5, w: 0.5, h: 0.5 };
		const res = await crop.applyCrop({ folder, saveDir, req: { scope: 'timed', rect }, createFromBuffer, now: () => 0 });
		assert.deepEqual([res.ok, res.cropped, res.skipped, res.failed], [true, 2, 0, 0]);
		const jpg = fs.readFileSync(path.join(folder, 'screenshot-0001.jpg'));
		assert.deepEqual([jpg[0], size(jpg)], [0xff, [480, 300]]);
		assert.deepEqual(size(fs.readFileSync(path.join(folder, 'screenshot-0002.png'))), [480, 300]);
		assert.deepEqual(size(fs.readFileSync(path.join(folder, 'manual-0001.png'))), [1920, 1080]); // out of scope
		assert.deepEqual(size(fs.readFileSync(path.join(folder, 'originals', 'screenshot-0001.jpg'))), [960, 600]);
		assert.equal(fs.existsSync(path.join(folder, 'originals', 'manual-0001.png')), false);
		assert.equal(fs.readdirSync(folder).some((f) => f.endsWith('.tmp')), false);
		const meta = readMeta(folder);
		assert.equal(meta.transcript[0].ocr, undefined);
		assert.equal(meta.transcript[2].ocr, 'manual text');
		assert.equal(meta.cropLog.length, 1);
		assert.deepEqual([meta.cropLog[0].scope, meta.cropLog[0].rect, meta.cropLog[0].at], ['timed', rect, '1970-01-01T00:00:00.000Z']);
		assert.ok(fs.existsSync(path.join(folder, 'transcript.md')));
		// A second crop keeps the first original.
		await crop.applyCrop({ folder, saveDir, req: { scope: 'all', rect: { x: 0, y: 0, w: 0.5, h: 0.5 } }, createFromBuffer });
		assert.deepEqual(size(fs.readFileSync(path.join(folder, 'originals', 'screenshot-0001.jpg'))), [960, 600]);
		assert.equal(readMeta(folder).cropLog.length, 2);
	});
	it('reports skipped (full-size crop, webp) and failed (undecodable) without touching them', async () => {
		const { saveDir, folder } = recording([
			{ file: 'screenshot-0001.png', ms: 1, auto: true, buf: fake(PNG, 100, 100) },
			{ file: 'screenshot-0002.webp', ms: 2, auto: true, buf: Buffer.concat([WEBP, Buffer.from('|100x100')]) },
			{ file: 'screenshot-0003.png', ms: 3, auto: true, buf: Buffer.concat([PNG, Buffer.from('garbage')]) },
		]);
		const full = await crop.applyCrop({ folder, saveDir, req: { scope: 'all', rect: { x: 0, y: 0, w: 1, h: 1 } }, createFromBuffer });
		assert.deepEqual([full.cropped, full.skipped, full.failed], [0, 2, 1]);
		assert.equal(fs.existsSync(path.join(folder, 'originals')), false);
		assert.equal(readMeta(folder).cropLog, undefined);
	});
	it('refuses an invalid rectangle, an empty scope and a recording in progress', async () => {
		const { saveDir, folder } = recording(IMGS);
		assert.equal((await crop.applyCrop({ folder, saveDir, req: { scope: 'all', rect: { x: 0, y: 0, w: 0.01, h: 1 } }, createFromBuffer })).ok, false);
		assert.equal((await crop.applyCrop({ folder, saveDir, req: { scope: 'selected', files: [], rect: { x: 0, y: 0, w: 0.5, h: 1 } }, createFromBuffer })).ok, false);
		const meta = readMeta(folder);
		fs.writeFileSync(path.join(folder, 'meta.json'), JSON.stringify({ ...meta, state: 'recording' }));
		assert.equal((await crop.applyCrop({ folder, saveDir, req: { scope: 'all', rect: { x: 0, y: 0, w: 0.5, h: 1 } }, createFromBuffer })).ok, false);
		assert.equal((await crop.applyCrop({ folder: os.tmpdir(), saveDir, req: { scope: 'all', rect: { x: 0, y: 0, w: 0.5, h: 1 } }, createFromBuffer })).ok, false);
	});
	it('restores the originals of a scope or all, and clears the matching log entries', async () => {
		const { saveDir, folder } = recording(IMGS);
		await crop.applyCrop({ folder, saveDir, req: { scope: 'all', rect: { x: 0, y: 0, w: 0.5, h: 0.5 } }, createFromBuffer });
		let info = crop.cropInfo({ folder, saveDir });
		assert.deepEqual([info.hasOriginals, info.cropCount, info.images.every((i) => i.original)], [true, 1, true]);
		const part = await crop.restoreOriginals({ folder, saveDir, req: { scope: 'manual' } });
		assert.deepEqual([part.restored, part.skipped], [1, 0]);
		assert.deepEqual(size(fs.readFileSync(path.join(folder, 'manual-0001.png'))), [1920, 1080]);
		assert.deepEqual(size(fs.readFileSync(path.join(folder, 'screenshot-0001.jpg'))), [480, 300]);
		assert.equal(readMeta(folder).cropLog[0].files.length, 2);
		const all = await crop.restoreOriginals({ folder, saveDir, req: { scope: 'all' } });
		assert.deepEqual([all.restored, all.skipped], [3, 0]); // the backups stay, so restoring again is harmless
		assert.deepEqual(size(fs.readFileSync(path.join(folder, 'screenshot-0002.png'))), [960, 600]);
		assert.equal(readMeta(folder).cropLog, undefined);
		assert.equal(fs.existsSync(path.join(folder, 'originals', 'manual-0001.png')), true);
	});
});

describe('crop dialog source', () => {
	const dir = path.join(__dirname, '..', '..', 'app', 'plugins', 'recorder', 'viewer');
	const src = fs.readFileSync(path.join(dir, 'cropDialog.js'), 'utf8');
	it('renders with textContent only and sends only fractions and names', () => {
		assert.doesNotMatch(src, /innerHTML|insertAdjacentHTML|document\.write|eval\(|setAttribute\("style"/);
		assert.match(src, /window\.recorderViewer\.cropApply\(req\)/);
		assert.match(src, /window\.recorderViewer\.cropRestore\(req\)/);
		assert.doesNotMatch(src, /\.url\b[^;]*(path|folder)/);
	});
	it('is wired into the page and the preload', () => {
		const html = fs.readFileSync(path.join(dir, 'viewer.html'), 'utf8');
		assert.match(html, /id="btn-crop"[^>]*hidden/);
		assert.ok(html.indexOf('cropGeometry.js') < html.indexOf('cropDialog.js'));
		const pre = fs.readFileSync(path.join(dir, 'viewerPreload.js'), 'utf8');
		for (const c of ['crop-info', 'crop-apply', 'crop-restore']) assert.match(pre, new RegExp(`local-viewer-${c}`));
		const win = fs.readFileSync(path.join(dir, '..', 'viewerCropIpc.js'), 'utf8');
		for (const c of ['crop-info', 'crop-apply', 'crop-restore']) assert.match(win, new RegExp(`ipc\\.handle\\("plugin:recorder:local-viewer-${c}"`));
	});
});
