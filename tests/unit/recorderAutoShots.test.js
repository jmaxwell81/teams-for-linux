'use strict';

const { describe, it, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const geometry = require('../../app/plugins/recorder/snap/geometry');
const { resolveDisplay } = require('../../app/plugins/recorder/snap/displays');
const ScreenshotCapturer = require('../../app/plugins/recorder/screenshots');
const { RecorderSession } = require('../../app/plugins/recorder/session');
const { buildMarkdown } = require('../../app/plugins/recorder/markdown');
const { validateChanges, mergeChanges } = require('../../app/plugins/teams2-settings/store');
const { windowRows, withShotSrc } = require('../../app/plugins/recorder/liveSnapshot');

// A fake NativeImage: `seed` decides the 16x16 picture the dedupe hash sees (a different seed is a different picture).
function fakeImage(seed, { width = 800, height = 400, empty = false } = {}) {
	const img = {
		seed,
		crops: [],
		resizes: [],
		isEmpty: () => empty,
		getSize: () => ({ width, height }),
		resize: (o) => (o.height ? { toBitmap: () => bitmap(seed) } : (img.resizes.push(o), fakeImage(seed, { width: o.width, height: Math.round((o.width * height) / width) }))),
		crop: (r) => (img.crops.push(r), fakeImage(seed, { width: r.width, height: r.height })),
		toPNG: () => Buffer.from('png'),
		toJPEG: (q) => Buffer.from(`jpeg-${seed}-q${q}-${width}x${height}`),
	};
	return img;
}
function bitmap(seed) {
	const b = Buffer.alloc(16 * 16 * 4, 255);
	for (let i = 0; i < 256; i++) if ((i * 7 + seed * 13) % 3 === 0 || (seed % 2 === 0 && i % 5 === 0)) b.fill(0, i * 4, i * 4 + 3);
	// seeds well apart in the Hamming sense: a block of dark pixels per seed
	for (let i = 0; i < 256; i++) if (Math.floor(i / 32) === seed % 8) b.fill(0, i * 4, i * 4 + 3);
	return b;
}

describe('saved region: fractions <-> pixels', () => {
	const region = { monitor: 'teams', x: 0.25, y: 0.1, width: 0.5, height: 0.5 };

	it('turns the fractions into a native pixel rect, rounded and inside the image', () => {
		assert.deepStrictEqual(geometry.regionToPixels(region, { width: 2000, height: 1000 }), { x: 500, y: 100, width: 1000, height: 500 });
		assert.deepStrictEqual(geometry.regionToPixels(region, { width: 3840, height: 2160 }), { x: 960, y: 216, width: 1920, height: 1080 });
		// rounding: edges are rounded, not the sizes, so neighbouring regions tile
		assert.deepStrictEqual(geometry.regionToPixels({ monitor: '1', x: 0.3333, y: 0, width: 0.3334, height: 1 }, { width: 100, height: 10 }), { x: 33, y: 0, width: 34, height: 10 });
		// right at the edge (+ epsilon) stays inside
		assert.deepStrictEqual(geometry.regionToPixels({ monitor: '1', x: 0.5, y: 0.5, width: 0.5000005, height: 0.5 }, { width: 101, height: 51 }), { x: 51, y: 26, width: 50, height: 25 });
		// a very thin region is at least 1 px
		assert.deepStrictEqual(geometry.regionToPixels({ monitor: '1', x: 0.5, y: 0.5, width: 0.02, height: 0.02 }, { width: 10, height: 10 }), { x: 5, y: 5, width: 1, height: 1 });
		assert.strictEqual(geometry.regionToPixels({ ...region, width: 0 }, { width: 100, height: 100 }), null);
		assert.strictEqual(geometry.regionToPixels(region, { width: 0, height: 0 }), null);
	});

	it('turns a picked pixel rect into fractions that give the same rect back', () => {
		const size = { width: 3840, height: 2160 };
		const rect = { x: 960, y: 216, width: 1920, height: 1080 };
		const r = geometry.rectToRegion(rect, size, 'teams');
		assert.deepStrictEqual(r, { monitor: 'teams', x: 0.25, y: 0.1, width: 0.5, height: 0.5 });
		assert.deepStrictEqual(geometry.regionToPixels(r, size), rect);
		// a rect that reaches the far edge never gives x + width above 1
		const full = geometry.rectToRegion({ x: 1, y: 1, width: 2999, height: 1999 }, { width: 3000, height: 2000 }, '2');
		assert.ok(full.x + full.width <= 1 + 1e-6 && full.y + full.height <= 1 + 1e-6);
		assert.strictEqual(geometry.rectToRegion({ x: 0, y: 0, width: 5, height: 5 }, size, 'teams'), null, 'under 2% is too small');
		assert.strictEqual(geometry.rectToRegion(null, size, 'teams'), null);
	});

	it('validates a region: numbers, ranges, minimum size, monitor spec', () => {
		assert.deepStrictEqual(geometry.validateRegion({ ...region, monitor: ' DP-1 ' }), { ...region, monitor: 'DP-1' });
		const bad = [null, 'x', [], {}, { ...region, x: '0.1' }, { ...region, x: -0.1 }, { ...region, x: 1 }, { ...region, y: NaN }, { ...region, width: 0.01 }, { ...region, height: 0 }, { ...region, x: 0.6 }, { ...region, y: 0.6 }, { ...region, monitor: '' }, { ...region, monitor: 'a\nb' }, { ...region, monitor: 'x'.repeat(65) }];
		for (const b of bad) assert.strictEqual(geometry.validateRegion(b), null, JSON.stringify(b));
		assert.ok(geometry.validateRegion({ ...region, x: 0.5, width: 0.5 }), 'x + width = 1 is fine');
	});

	it('describes it for the panel', () => {
		assert.strictEqual(geometry.describeRegion({ monitor: 'DP-2', x: 0, y: 0, width: 0.62, height: 0.41 }), '62% x 41% of DP-2');
		assert.strictEqual(geometry.describeRegion(region), '50% x 50% of the Teams monitor');
		assert.strictEqual(geometry.describeRegion({ ...region, monitor: '2' }), '50% x 50% of monitor 2');
		assert.strictEqual(geometry.describeRegion(null), '');
	});

	it('strict monitor lookup gives null for a monitor that is not there', () => {
		const displays = [{ id: 1, label: 'DP-1', bounds: { x: 0, y: 0, width: 100, height: 100 } }, { id: 2, label: 'HDMI-A-1', bounds: { x: 100, y: 0, width: 100, height: 100 } }];
		const ctx = { displays, primary: displays[0] };
		assert.strictEqual(resolveDisplay('3', ctx, { strict: true }), null);
		assert.strictEqual(resolveDisplay('DP-9', ctx, { strict: true }), null);
		assert.strictEqual(resolveDisplay('hdmi', ctx, { strict: true }).id, 2);
		assert.strictEqual(resolveDisplay('3', ctx).id, 1, 'not strict: the primary one, as before');
	});
});

describe('settings: recorder.screenshotSource / screenshotRegion / screenshotsInline', () => {
	it('accepts a valid region and the two sources, rejects the rest', () => {
		const ok = validateChanges({ 'recorder.screenshotRegion': { monitor: 'teams', x: 0.1, y: 0.1, width: 0.5, height: 0.5 }, 'recorder.screenshotSource': 'region', 'recorder.screenshotsInline': false });
		assert.deepStrictEqual(ok.errors, {});
		assert.strictEqual(ok.clean['recorder.screenshotSource'], 'region');
		for (const region of [{ monitor: 'teams', x: 0.8, y: 0, width: 0.5, height: 0.5 }, { monitor: 'teams' }, 'all', 5, [], { monitor: 'teams', x: 0, y: 0, width: 0.001, height: 1 }]) {
			assert.ok(validateChanges({ 'recorder.screenshotRegion': region }).errors['recorder.screenshotRegion'], JSON.stringify(region));
		}
		assert.ok(validateChanges({ 'recorder.screenshotSource': 'screen' }).errors['recorder.screenshotSource']);
		assert.ok(validateChanges({ 'recorder.screenshotsInline': 'yes' }).errors['recorder.screenshotsInline']);
		// null removes the key (back to "none chosen")
		assert.deepStrictEqual(validateChanges({ 'recorder.screenshotRegion': null }).clean, { 'recorder.screenshotRegion': null });
		assert.deepStrictEqual(mergeChanges({ recorder: { enabled: true } }, ok.clean).recorder.screenshotRegion, { monitor: 'teams', x: 0.1, y: 0.1, width: 0.5, height: 0.5 });
	});

	it('applies live: the three options and the region are live paths', () => {
		const { LIVE_PATHS } = require('../../app/plugins/teams2-settings/schema');
		for (const p of ['recorder.screenshotSource', 'recorder.screenshotRegion', 'recorder.screenshotsInline', 'recorder.screenshotIntervalSec']) assert.ok(LIVE_PATHS.has(p), p);
	});
});

describe('ScreenshotCapturer', () => {
	const make = (over = {}) => {
		const shots = [];
		const hints = [];
		const cap = new ScreenshotCapturer({
			getTarget: () => ({ isDestroyed: () => false, capturePage: async () => fakeImage(1, { width: 1920, height: 1080 }) }),
			onShot: (jpeg, elapsed) => shots.push([jpeg.toString(), elapsed]),
			getElapsed: () => 12000,
			onHint: (t) => hints.push(t),
			...over,
		});
		return { cap, shots, hints };
	};

	it('region: crops come from the injected grab, saved at q90 native size, with the elapsed time of the tick', async () => {
		let n = 0;
		const { cap, shots } = make({ grabRegion: async () => fakeImage(++n, { width: 1500, height: 700 }) });
		cap.start(60, { source: 'region' });
		assert.strictEqual(await cap.captureOnce(), true);
		cap.stop();
		assert.deepStrictEqual(shots, [['jpeg-1-q90-1500x700', 12000]]);
	});

	it('region: only brings a picture down above 2560 px wide', async () => {
		const big = fakeImage(2, { width: 5120, height: 2880 });
		const { cap, shots } = make({ grabRegion: async () => big });
		cap.start(60, { source: 'region' });
		await cap.captureOnce();
		cap.stop();
		assert.deepStrictEqual(big.resizes, [{ width: 2560, quality: 'best' }]);
		assert.match(shots[0][0], /q90-2560x1440/);
	});

	it('teams window keeps its 960 px q70 pictures', async () => {
		const { cap, shots } = make();
		cap.start(60);
		await cap.captureOnce();
		cap.stop();
		assert.match(shots[0][0], /q70-960x540/);
	});

	it('drops a picture like one already saved, keeps a different one', async () => {
		let seed = 1;
		const { cap, shots } = make({ grabRegion: async () => fakeImage(seed) });
		cap.start(60, { source: 'region' });
		assert.strictEqual(await cap.captureOnce(), true);
		assert.strictEqual(await cap.captureOnce(), false, 'same picture');
		seed = 4;
		assert.strictEqual(await cap.captureOnce(), true);
		cap.stop();
		assert.strictEqual(shots.length, 2);
	});

	it('skips an empty or missing grab quietly', async () => {
		const warn = mock.method(console, 'warn', () => {});
		try {
			let frame = fakeImage(1, { empty: true });
			const { cap, shots } = make({ grabRegion: async () => frame });
			cap.start(60, { source: 'region' });
			assert.strictEqual(await cap.captureOnce(), false);
			frame = null;
			assert.strictEqual(await cap.captureOnce(), false);
			cap.stop();
			assert.strictEqual(shots.length, 0);
			assert.strictEqual(warn.mock.callCount(), 0);
		} finally {
			warn.mock.restore();
		}
	});

	it('does not start a grab while the previous one runs', async () => {
		let release;
		let calls = 0;
		const { cap, shots } = make({ grabRegion: () => (calls++, new Promise((r) => { release = () => r(fakeImage(3)); })) });
		cap.start(60, { source: 'region' });
		const first = cap.captureOnce();
		assert.strictEqual(await cap.captureOnce(), false);
		release();
		assert.strictEqual(await first, true);
		cap.stop();
		assert.strictEqual(calls, 1);
		assert.strictEqual(shots.length, 1);
	});

	it('never goes under 3 s for a region, 1 s for the Teams window', () => {
		assert.strictEqual(ScreenshotCapturer.effectiveIntervalSec(1, 'region'), 3);
		assert.strictEqual(ScreenshotCapturer.effectiveIntervalSec(10, 'region'), 10);
		assert.strictEqual(ScreenshotCapturer.effectiveIntervalSec(1, 'teams'), 1);
		assert.strictEqual(ScreenshotCapturer.effectiveIntervalSec(0, 'teams'), 5);
		mock.timers.enable({ apis: ['setInterval'] });
		try {
			let grabs = 0;
			const { cap } = make({ grabRegion: async () => (grabs++, null) });
			cap.start(1, { source: 'region' });
			mock.timers.tick(2900);
			assert.strictEqual(grabs, 0);
			mock.timers.tick(200);
			assert.strictEqual(grabs, 1);
			cap.stop();
			mock.timers.tick(10000);
			assert.strictEqual(grabs, 1, 'stopped');
		} finally {
			mock.timers.reset();
		}
	});

	it('falls back to the Teams window for that tick, with a hint, and clears the hint when the region works again', async () => {
		let usable = false;
		const { cap, shots, hints } = make({
			grabRegion: async () => {
				if (!usable) throw ScreenshotCapturer.fallbackError('No region chosen yet: capturing the Teams window.');
				return fakeImage(5, { width: 640, height: 480 });
			},
		});
		cap.start(60, { source: 'region' });
		assert.strictEqual(await cap.captureOnce(), true);
		assert.match(shots[0][0], /q70-960x540/, 'the Teams window picture');
		usable = true;
		await cap.captureOnce();
		cap.stop();
		assert.match(shots[1][0], /q90-640x480/);
		assert.deepStrictEqual(hints, ['No region chosen yet: capturing the Teams window.', '']);
	});

	it('a failing grab warns once a minute at most, with no detail beyond the message, and never throws', async () => {
		const warn = mock.method(console, 'warn', () => {});
		let t = 0;
		try {
			const { cap } = make({ grabRegion: async () => { throw new Error('kwin: failed; spectacle failed'); }, now: () => t });
			cap.start(60, { source: 'region' });
			for (let i = 0; i < 5; i++) assert.strictEqual(await cap.captureOnce(), false);
			assert.strictEqual(warn.mock.callCount(), 1);
			t = 61000;
			await cap.captureOnce();
			cap.stop();
			assert.strictEqual(warn.mock.callCount(), 2);
		} finally {
			warn.mock.restore();
		}
	});
});

describe('RecorderSession.addShot inline rows', () => {
	let dir;
	beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoshot-')); });
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	it('adds an auto row with the same timestamp meta.shots gets, sorted among the captions', () => {
		const s = new RecorderSession({ baseDir: dir, settings: {} });
		s.apply({ op: 'add', entry: { elapsed: '00:01', timestamp: 1000, author: 'Ann', text: 'hello' } });
		s.apply({ op: 'add', entry: { elapsed: '01:30', timestamp: 90000, author: 'Ann', text: 'later' } });
		const file = s.addShot(Buffer.from('a'), 65000, { inline: true });
		assert.strictEqual(file, 'screenshot-0001.jpg');
		s.checkpoint();
		const meta = JSON.parse(fs.readFileSync(path.join(s.dir, 'meta.json'), 'utf8'));
		assert.deepStrictEqual(meta.shots, [{ file: 'screenshot-0001.jpg', elapsed: '01:05', timestamp: 65000 }]);
		const row = meta.transcript.find((e) => e.source === 'shot');
		assert.ok(row.uid);
		assert.deepStrictEqual({ ...row, uid: undefined }, { uid: undefined, source: 'shot', auto: true, author: 'Screenshot', text: '', elapsed: '01:05', timestamp: 65000, images: [{ file: 'screenshot-0001.jpg', alt: 'Screenshot 01:05' }] });
		assert.strictEqual(row.timestamp, meta.shots[0].timestamp);
		assert.deepStrictEqual(meta.transcript.map((e) => e.text || e.source), ['hello', 'shot', 'later'], 'time order');
		const md = fs.readFileSync(path.join(s.dir, 'transcript.md'), 'utf8');
		assert.match(md, /\*\*\[01:05\]\*\* 📷 \*\*Screenshot:\*\*\n\n!\[Screenshot 01:05\]\(screenshot-0001\.jpg\)/);
		assert.doesNotMatch(md, /Screenshot 01:05 01:05/);
	});

	it('makes no row without inline, none for a duplicate picture, and leaves manual names alone', () => {
		const s = new RecorderSession({ baseDir: dir, settings: {} });
		s.addShot(Buffer.from('a'), 1000);
		assert.strictEqual(s.merged().length, 0);
		assert.strictEqual(s.addShot(Buffer.from('b'), 2000, { inline: true }), 'screenshot-0002.jpg');
		assert.strictEqual(s.addShot(Buffer.from('b'), 3000, { inline: true }), null);
		assert.strictEqual(s.merged().length, 1);
		const manual = s.addManualShot(Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('rest-of-png')]), { caption: 'x' });
		assert.strictEqual(manual.images[0].file, 'manual-0001.png', 'the manual counter ignores screenshot-NNNN');
	});

	it('an auto row can have a caption edited like a manual one, and the summary prompt skips it until it has one', () => {
		const s = new RecorderSession({ baseDir: dir, settings: {} });
		s.addShot(Buffer.from('a'), 1000, { inline: true });
		const [row] = s.merged();
		assert.strictEqual(s.editEntry({ uid: row.uid, text: 'the budget slide' }).ok, true);
		assert.strictEqual(s.merged()[0].text, 'the budget slide');
		const { summarizeMeta } = require('../../app/plugins/recorder/summarizer');
		let prompt = '';
		const fetchFn = async (url, init) => ({ ok: true, json: async () => (prompt = JSON.parse(init.body).messages[0].content, { choices: [{ message: { content: 'ok' } }] }) });
		const meta = { title: 'T', transcript: [{ elapsed: '00:01', author: 'Ann', text: 'hi' }, { elapsed: '00:05', source: 'shot', auto: true, text: '', author: 'Screenshot' }, { elapsed: '00:09', source: 'shot', auto: true, text: 'the budget slide', author: 'Screenshot' }] };
		return summarizeMeta(meta, { provider: 'openai', endpoint: 'http://127.0.0.1:1/v1', model: 'm' }, { fetchFn }).then(() => {
			assert.doesNotMatch(prompt, /\[00:05\]/);
			assert.match(prompt, /\[00:09\] \(screenshot: the budget slide\)/);
		});
	});

	it('meta.json stays small: a 1 h recording at 5 s is a few hundred rows of under 300 bytes each', () => {
		const s = new RecorderSession({ baseDir: dir, settings: {} });
		for (let i = 0; i < 720; i++) s.addShot(Buffer.from(`pic${i}`), i * 5000, { inline: true });
		const bytes = JSON.stringify(s.merged()).length;
		assert.ok(bytes / 720 < 300, `${bytes / 720} bytes per row`);
		assert.strictEqual(windowRows(s.merged()).length, 200, 'the live panel only gets the last 200 rows');
	});

	it('transcript.md helper keeps a manual caption row unchanged', () => {
		const md = buildMarkdown({ transcript: [{ elapsed: '00:05', source: 'shot', author: 'Screenshot', text: 'cap', images: [{ file: 'manual-0001.png', alt: 'Screenshot' }] }], duration: 0, recordedAt: 0 });
		assert.match(md, /!\[Screenshot 00:05\]\(manual-0001\.png\)/);
	});

	it('the live snapshot gives an auto row a src and rejects odd names', () => {
		const rows = windowRows([{ uid: 'u', source: 'shot', auto: true, elapsed: '00:05', timestamp: 5000, text: '', images: [{ file: 'screenshot-0003.jpg' }] }, { uid: 'v', source: 'shot', auto: true, elapsed: '00:06', timestamp: 6000, text: '', images: [{ file: '../screenshot-0003.jpg' }] }]);
		const out = withShotSrc(rows, '/tmp/rec');
		assert.strictEqual(out[0].src, 'file:///tmp/rec/screenshot-0003.jpg');
		assert.strictEqual(out[0].auto, true);
		assert.strictEqual(out[1].src, undefined);
	});
});

describe('RecorderManager interval screenshots', () => {
	const electronPath = require.resolve('electron');
	const managerPath = require.resolve('../../app/plugins/recorder/index');
	let base;
	let ipc;

	beforeEach(() => {
		ipc = new EventEmitter();
		ipc.handle = () => {};
		require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: { globalShortcut: { register: () => true }, ipcMain: ipc, Notification: { isSupported: () => false } } };
		base = fs.mkdtempSync(path.join(os.tmpdir(), 'autoshot-mgr-'));
		delete require.cache[managerPath];
	});
	afterEach(() => {
		mock.timers.reset();
		delete require.cache[managerPath];
		delete require.cache[electronPath];
		fs.rmSync(base, { recursive: true, force: true });
	});

	const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

	it('region source: grabs the saved fractions at native size, saves an inline row, and shows it in the live state; options apply live', async () => {
		const Manager = require(managerPath);
		const grabs = [];
		const crops = [];
		const config = { recorder: { enabled: true, saveDir: base, screenshots: true, screenshotIntervalSec: 1, screenshotSource: 'region', screenshotRegion: { monitor: 'DP-1', x: 0.25, y: 0.1, width: 0.5, height: 0.5 } } };
		const page = { id: 1, isDestroyed: () => false, send() {}, capturePage: async () => fakeImage(9, { width: 640, height: 360 }), on() {}, once() {}, getZoomFactor: () => 1 };
		const manager = new Manager(config, {
			getMainWebContents: () => page,
			grabDisplay: async (spec, opts) => {
				grabs.push([spec, opts]);
				const img = fakeImage(grabs.length * 3 + 1, { width: 2000, height: 1000 });
				const crop = img.crop;
				img.crop = (r) => (crops.push(r), crop(r));
				return { image: img };
			},
		});
		manager.initialize();
		mock.timers.enable({ apis: ['setInterval'] });
		manager.start();
		mock.timers.tick(3000);
		await flush();
		assert.deepStrictEqual(grabs[0], ['DP-1', { silent: true, strict: true }]);
		assert.deepStrictEqual(crops[0], { x: 500, y: 100, width: 1000, height: 500 });
		let live = manager.getLiveState();
		assert.strictEqual(live.screenshotSource, 'region');
		assert.strictEqual(live.screenshotRegionText, '50% x 50% of DP-1');
		assert.strictEqual(live.screenshotsInline, true);
		const row = live.rows.find((r) => r.auto);
		assert.ok(row, 'an inline row');
		assert.strictEqual(row.shot, 'screenshot-0001.jpg');
		assert.match(row.src, /screenshot-0001\.jpg$/);
		assert.ok(fs.existsSync(path.join(live.folder, 'screenshot-0001.jpg')));

		// inline off at once: the next picture has no row
		config.recorder.screenshotsInline = false;
		manager.reconfigure();
		mock.timers.tick(3000);
		await flush();
		live = manager.getLiveState();
		assert.strictEqual(live.rows.filter((r) => r.auto).length, 1);
		assert.strictEqual(manager.getLiveState().screenshotsInline, false);
		assert.ok(fs.existsSync(path.join(live.folder, 'screenshot-0002.jpg')), 'still in meta.shots');

		// back to the Teams window at once; stopping stops the timer
		config.recorder.screenshotSource = 'teams';
		manager.reconfigure();
		const before = grabs.length;
		mock.timers.tick(1000);
		await flush();
		assert.strictEqual(grabs.length, before, 'no more region grabs');
		await manager.stop();
		const after = manager.getLiveState().rows.length;
		mock.timers.tick(10000);
		await flush();
		assert.strictEqual(manager.getLiveState().rows.length, after);
		await manager.dispose();
	});

	it('region source without a usable region or monitor captures the Teams window and says why', async () => {
		const Manager = require(managerPath);
		const config = { recorder: { enabled: true, saveDir: base, screenshots: true, screenshotSource: 'region', screenshotRegion: null } };
		const page = { id: 1, isDestroyed: () => false, send() {}, capturePage: async () => fakeImage(9, { width: 1920, height: 1080 }), on() {}, once() {}, getZoomFactor: () => 1 };
		const missing = Object.assign(new Error('The monitor was not found.'), { code: 'NO_MONITOR' });
		let grabError = missing;
		const manager = new Manager(config, { getMainWebContents: () => page, grabDisplay: async () => { throw grabError; } });
		manager.initialize();
		mock.timers.enable({ apis: ['setInterval'] });
		manager.start();
		mock.timers.tick(5000);
		await flush();
		let live = manager.getLiveState();
		assert.match(live.screenshotHint, /No region chosen/);
		assert.strictEqual(live.rows.filter((r) => r.auto).length, 1, 'the Teams window picture was saved');
		config.recorder.screenshotRegion = { monitor: 'DP-9', x: 0, y: 0, width: 0.5, height: 0.5 };
		config.recorder.screenshotSource = 'region';
		mock.timers.tick(5000);
		await flush();
		live = manager.getLiveState();
		assert.match(live.screenshotHint, /monitor was not found/);
		config.recorder.screenshotSource = 'teams';
		manager.reconfigure();
		assert.strictEqual(manager.getLiveState().screenshotHint, '', 'no hint for the Teams source');
		grabError = new Error('boom');
		await manager.stop();
		await manager.dispose();
	});
});

describe('RecorderLivePanel.chooseRegion', () => {
	const electronPath = require.resolve('electron');
	const livePath = require.resolve('../../app/plugins/recorder/livePanel');
	const handlers = new Map();
	let Panel;

	beforeEach(() => {
		handlers.clear();
		require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: { ipcMain: { handle: (c, fn) => handlers.set(c, fn), removeHandler() {} }, shell: {}, WebContentsView: class {}, globalShortcut: {}, nativeTheme: { on() {} } } };
		delete require.cache[livePath];
		Panel = require(livePath);
	});
	afterEach(() => {
		delete require.cache[livePath];
		delete require.cache[electronPath];
	});

	const make = (snap, saved) => new Panel({ recorder: { isEnabled: () => true }, getConfig: () => ({}), getWindow: () => null, getTeams: () => null, stateFile: path.join(os.tmpdir(), 'x.json'), save: (c) => (saved.push(c), { ok: true }), openViewer() {}, snap });

	it('saves a valid choice with the source switched to region, through the settings store', async () => {
		const saved = [];
		const region = { monitor: 'teams', x: 0.1, y: 0.2, width: 0.5, height: 0.4 };
		const res = await make({ chooseRegion: async () => ({ ok: true, region }) }, saved).chooseRegion();
		assert.deepStrictEqual(saved, [{ 'recorder.screenshotRegion': region, 'recorder.screenshotSource': 'region' }]);
		assert.strictEqual(res.ok, true);
		assert.match(res.message, /50% x 40% of the Teams monitor/);
	});

	it('does not save a bad region from the tool, a cancel or an error', async () => {
		const saved = [];
		const bad = await make({ chooseRegion: async () => ({ ok: true, region: { monitor: 'teams', x: 2, y: 0, width: 1, height: 1 } }) }, saved).chooseRegion();
		assert.strictEqual(bad.ok, false);
		const canceled = await make({ chooseRegion: async () => ({ ok: false, canceled: true }) }, saved).chooseRegion();
		assert.strictEqual(canceled.canceled, true);
		assert.strictEqual((await make(null, saved).chooseRegion()).ok, false);
		assert.deepStrictEqual(saved, []);
	});

	it('the panel can switch the source and the inline option, and only with valid values', () => {
		const { OPTIONS } = Panel;
		assert.ok(OPTIONS.screenshotSource.valid('region') && OPTIONS.screenshotSource.valid('teams') && !OPTIONS.screenshotSource.valid('screen'));
		assert.ok(OPTIONS.screenshotsInline.valid(false) && !OPTIONS.screenshotsInline.valid('no'));
		assert.strictEqual(OPTIONS.screenshotSource.path, 'recorder.screenshotSource');
		assert.ok(Panel.CHANNELS.includes('plugin:recorder:local-live-choose-region'));
	});

	it('the choose-region channel answers only to the panel window', async () => {
		const panel = make({ chooseRegion: async () => ({ ok: true, region: { monitor: 'teams', x: 0, y: 0, width: 1, height: 1 } }) }, []);
		panel.initialize();
		const handle = handlers.get('plugin:recorder:local-live-choose-region');
		if (handle) assert.deepStrictEqual(await handle({ sender: {} }), { ok: false, error: 'denied' });
		panel.dispose();
	});
});

describe('SnapTool.grabDisplay and chooseRegion', () => {
	const toolPath = require.resolve('../../app/plugins/recorder/snap/tool');
	const pickerPath = require.resolve('../../app/plugins/recorder/snap/pickerWindow');
	let tmp;
	let picked;
	let SnapTool;

	const displays = [
		{ id: 1, label: 'DP-1', scaleFactor: 1, bounds: { x: 0, y: 0, width: 1000, height: 500 } },
		{ id: 2, label: 'DP-2', scaleFactor: 1, bounds: { x: 1000, y: 0, width: 1000, height: 500 } },
	];
	const electron = {
		screen: { getAllDisplays: () => displays, getPrimaryDisplay: () => displays[0], getCursorScreenPoint: () => ({ x: 10, y: 10 }), getDisplayNearestPoint: () => displays[0] },
		nativeImage: { createFromBuffer: () => fakeImage(1, { width: 1000, height: 500 }) },
	};
	const make = (env, config = {}, execLog = []) =>
		new SnapTool({
			electron,
			platform: 'linux',
			env,
			tmpDir: tmp,
			getConfig: () => config,
			getTeams: () => null,
			getStageRect: () => null,
			getTeamsBounds: () => null,
			deliver: () => ({ ok: true }),
			execFile: (cmd, args, opts, cb) => { execLog.push([cmd, args]); fs.writeFileSync(args.at(-1), 'png'); cb(null); },
		});

	beforeEach(() => {
		tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'autoshot-tool-'));
		picked = null;
		require.cache[pickerPath] = { id: pickerPath, filename: pickerPath, loaded: true, exports: { openPicker: async ({ image, captureDisplay }) => (picked ? { selection: picked, image, display: captureDisplay } : null), validSelection: () => null, isTooSmall: () => false } };
		delete require.cache[toolPath];
		SnapTool = require(toolPath);
	});
	afterEach(() => {
		delete require.cache[pickerPath];
		delete require.cache[toolPath];
		fs.rmSync(tmp, { recursive: true, force: true });
	});

	it('a strict grab of a monitor that is not there fails with NO_MONITOR before any tool runs', async () => {
		const log = [];
		const tool = make({ WAYLAND_DISPLAY: 'w', XDG_CURRENT_DESKTOP: 'sway' }, {}, log);
		await assert.rejects(tool.grabDisplay('DP-9', { silent: true, strict: true }), (e) => e.code === 'NO_MONITOR');
		assert.deepStrictEqual(log, []);
		const { display } = await tool.grabDisplay('DP-2', { silent: true, strict: true });
		assert.strictEqual(display.id, 2);
		assert.strictEqual(log[0][0], 'grim');
	});

	it('a silent grab never falls through to Electron on Wayland (a portal prompt), but does elsewhere', async () => {
		const failing = (cmd, args, opts, cb) => cb(Object.assign(new Error('x'), { code: 'ENOENT' }));
		const tool = new SnapTool({ electron: { ...electron, desktopCapturer: { getSources: async () => { throw new Error('prompt shown'); } } }, platform: 'linux', env: { WAYLAND_DISPLAY: 'w', XDG_CURRENT_DESKTOP: 'sway' }, tmpDir: tmp, getConfig: () => ({}), getTeams: () => null, getStageRect: () => null, getTeamsBounds: () => null, deliver: () => ({}), execFile: failing });
		await assert.rejects(tool.grabDisplay('1', { silent: true }), (e) => /grim: grim is not installed; spectacle: spectacle is not installed\)$/.test(e.message));
		await assert.rejects(tool.grabDisplay('1', { silent: false }), /electron: prompt shown/);
	});

	it('chooseRegion turns the confirmed selection into fractions of the grabbed monitor and keeps the monitor keyword', async () => {
		picked = { x: 100, y: 50, width: 400, height: 200, viewport: { width: 500, height: 250 } }; // the picture is shown at half size
		const tool = make({ WAYLAND_DISPLAY: 'w', XDG_CURRENT_DESKTOP: 'sway' }, { captureMonitor: 'primary' });
		const res = await tool.chooseRegion();
		assert.deepStrictEqual(res, { ok: true, region: { monitor: 'primary', x: 0.2, y: 0.2, width: 0.8, height: 0.8 } });
	});

	it('capture("saved") crops the saved region at once, with no picker, and says so when none is saved', async () => {
		let delivered = null;
		const tool = new SnapTool({
			electron, platform: 'linux', env: { WAYLAND_DISPLAY: 'w', XDG_CURRENT_DESKTOP: 'sway' }, tmpDir: tmp, getConfig: () => ({}),
			getTeams: () => null, getStageRect: () => null, getTeamsBounds: () => null, notify: () => {},
			deliver: (png) => ((delivered = png), { ok: true, recording: true, elapsed: '00:01' }),
			execFile: (cmd, args, opts, cb) => { fs.writeFileSync(args.at(-1), 'png'); cb(null); },
		});
		const none = await tool.capture('saved', { region: null });
		assert.strictEqual(none.ok, false);
		assert.match(none.error, /No region has been chosen/);
		picked = null; // the picker must not open
		const res = await tool.capture('saved', { region: { monitor: '1', x: 0.1, y: 0.1, width: 0.5, height: 0.5 } });
		assert.strictEqual(res.ok, true);
		assert.ok(delivered);
	});

	it('chooseRegion pins "cursor" to the monitor number, reports a cancel, and never throws', async () => {
		picked = { x: 0, y: 0, width: 250, height: 125, viewport: { width: 500, height: 250 } };
		const tool = make({ WAYLAND_DISPLAY: 'w', XDG_CURRENT_DESKTOP: 'sway' }, { captureMonitor: 'cursor' });
		assert.deepStrictEqual((await tool.chooseRegion()).region, { monitor: '1', x: 0, y: 0, width: 0.5, height: 0.5 });
		picked = null;
		assert.deepStrictEqual(await tool.chooseRegion(), { ok: false, canceled: true });
		const warn = mock.method(console, 'warn', () => {});
		try {
			const broken = make({ WAYLAND_DISPLAY: 'w', XDG_CURRENT_DESKTOP: 'sway' }, { backend: 'electron' });
			const res = await broken.chooseRegion();
			assert.strictEqual(res.ok, false);
			assert.ok(res.error);
		} finally {
			warn.mock.restore();
		}
	});
});

describe('ScreenshotCapturer.hold', () => {
	const ScreenshotCapturer = require('../../app/plugins/recorder/screenshots');
	it('takes no timed screenshot while a manual capture is held, nor in the settling time after it', async () => {
		let t = 1000;
		let taken = 0;
		const capturer = new ScreenshotCapturer({
			getTarget: () => ({ isDestroyed: () => false, capturePage: async () => { taken++; return fakeImage(taken, { width: 400, height: 300 }); } }),
			onShot: () => {},
			getElapsed: () => 0,
			now: () => t,
		});
		capturer.hold(true);
		await capturer.captureOnce();
		assert.strictEqual(taken, 0);
		capturer.hold(false, 2000);
		await capturer.captureOnce();
		assert.strictEqual(taken, 0); // still settling
		t += 2500;
		await capturer.captureOnce();
		assert.strictEqual(taken, 1);
	});
});

describe('recorder.screenshotDeleteOneClick', () => {
	const fs = require('node:fs');
	const root = path.join(__dirname, '../../app/plugins/recorder');
	it('is on by default, declared in the settings, and reaches the live panel', () => {
		const fragment = fs.readFileSync(path.join(root, 'configFragment.js'), 'utf8');
		assert.match(fragment, /"screenshotDeleteOneClick": true/);
		assert.match(fragment, /"recorder\.screenshotDeleteOneClick": \{\s*"label"/);
		assert.match(fs.readFileSync(path.join(root, 'index.js'), 'utf8'), /screenshotDeleteOneClick: c\.screenshotDeleteOneClick !== false/);
	});
	it('the panel deletes a screenshot at the first click but still arms notes and bookmarks', () => {
		const js = fs.readFileSync(path.join(root, 'live/panel.js'), 'utf8');
		assert.match(js, /const oneClick = r\.source !== "mark" && r\.source !== "note" && state\?\.live\?\.screenshotDeleteOneClick !== false;/);
		assert.match(js, /if \(!oneClick && armed\?\.uid !== r\.uid\)/);
	});
});
