'use strict';

// The stage view classifier (renderer/stageView.js), the skip decision for timed screenshots and the IPC path that carries it.
// No DOM: a tiny fake element tree answers querySelectorAll / getBoundingClientRect / getClientRects.

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const { classifyStage, PAGE_EXPRESSION } = require('../../app/plugins/recorder/renderer/stageView');
const sel = require('../../app/plugins/recorder/renderer/selectors');
const ScreenshotAgent = require('../../app/plugins/recorder/screenshotAgent');
const ScreenshotCapturer = require('../../app/plugins/recorder/screenshots');
const { validStageView } = require('../../app/plugins/recorder/recorderIpc');

const VW = 1600;
const VH = 900;
const STAGE = { left: 0, top: 100, width: 1600, height: 700 };
const rectOf = ({ left, top, width, height }) => ({ left, top, width, height, right: left + width, bottom: top + height });

// An element with children keyed by selector; querySelectorAll(sel) returns those registered for that exact selector.
function el(rect, { tag = 'div', kids = {}, tid = null, hidden = false } = {}) {
	return {
		tagName: tag.toUpperCase(),
		hidden: false,
		getBoundingClientRect: () => rectOf(rect),
		getClientRects: () => (hidden ? [] : [rectOf(rect)]),
		getAttribute: (n) => (n === 'data-tid' ? tid : null),
		querySelectorAll: (s) => kids[s] ?? [],
	};
}
const tile = (i, size = 200) => el({ left: (i % 4) * size, top: 100 + Math.floor(i / 4) * size, width: size, height: size });

// A document whose stage (first stage selector) holds `stageKids`; `docKids` are matched on the document itself.
function makeDoc({ stageKids = {}, docKids = {}, noStage = false } = {}) {
	const stage = el(STAGE, { kids: stageKids });
	return { defaultView: { innerWidth: VW, innerHeight: VH }, querySelectorAll: (s) => (!noStage && s === sel.list('stage')[0] ? [stage] : docKids[s] ?? []) };
}
const NAMETAG = sel.list('stageTiles')[0];
const nametags = (n) => ({ [NAMETAG]: Array.from({ length: n }, (_, i) => tile(i)) });

describe('classifyStage', () => {
	it('gallery: 6 name tags, no shared content', () => {
		const r = classifyStage(makeDoc({ stageKids: nametags(6) }));
		assert.strictEqual(r.view, 'gallery');
		assert.strictEqual(r.evidence.tiles, 6);
	});

	it('gallery: counts <video> elements as tiles too', () => {
		const videos = Array.from({ length: 4 }, (_, i) => el({ left: i * 400, top: 100, width: 400, height: 300 }, { tag: 'video' }));
		assert.strictEqual(classifyStage(makeDoc({ stageKids: { video: videos } })).view, 'gallery');
	});

	it('share by selector: a large shared-content element', () => {
		const big = el({ left: 0, top: 100, width: 1400, height: 700 });
		const r = classifyStage(makeDoc({ stageKids: nametags(6), docKids: { [sel.list('shareContent')[0]]: [big] } }));
		assert.strictEqual(r.view, 'share');
		assert.strictEqual(r.evidence.shareContent, 1);
	});

	it('a share-like element that is small (the toolbar Share button) is not a share signal', () => {
		const button = el({ left: 700, top: 10, width: 40, height: 40 });
		assert.strictEqual(classifyStage(makeDoc({ stageKids: nametags(6), docKids: { [sel.list('shareContent')[4]]: [button] } })).view, 'gallery');
	});

	it('share by selector: a visible Stop sharing button', () => {
		const stop = el({ left: 700, top: 10, width: 90, height: 30 });
		assert.strictEqual(classifyStage(makeDoc({ stageKids: nametags(6), docKids: { [sel.list('shareControl')[0]]: [stop] } })).view, 'share');
	});

	it('a hidden Stop sharing button is ignored', () => {
		const stop = el({ left: 700, top: 10, width: 90, height: 30 }, { hidden: true });
		assert.strictEqual(classifyStage(makeDoc({ stageKids: nametags(6), docKids: { [sel.list('shareControl')[0]]: [stop] } })).view, 'gallery');
	});

	it('share by geometry: one video covers most of the stage beside small tiles', () => {
		const content = el({ left: 0, top: 100, width: 1400, height: 700 }, { tag: 'video' });
		const strip = [0, 1, 2].map((i) => el({ left: 1400, top: 100 + i * 100, width: 200, height: 100 }));
		const r = classifyStage(makeDoc({ stageKids: { video: [content], [NAMETAG]: strip } }));
		assert.strictEqual(r.view, 'share');
		assert.ok(r.evidence.largestMediaPct > 55);
	});

	it('a gallery with one huge video is not a gallery', () => {
		const content = el({ left: 0, top: 100, width: 1500, height: 700 }, { tag: 'video' });
		assert.notStrictEqual(classifyStage(makeDoc({ stageKids: { video: [content], [NAMETAG]: nametags(5)[NAMETAG] } })).view, 'gallery');
	});

	it('spotlight of a single camera is unknown', () => {
		const cam = el({ left: 0, top: 100, width: 1500, height: 700 }, { tag: 'video' });
		assert.strictEqual(classifyStage(makeDoc({ stageKids: { video: [cam] } })).view, 'unknown');
	});

	it('fewer than 4 tiles is unknown', () => {
		assert.strictEqual(classifyStage(makeDoc({ stageKids: nametags(3) })).view, 'unknown');
	});

	it('no stage found is unknown even with many tiles around (fail-open)', () => {
		assert.strictEqual(classifyStage(makeDoc({ noStage: true, docKids: nametags(8) })).view, 'unknown');
	});

	it('nothing found, an empty document or a throwing one is unknown', () => {
		assert.strictEqual(classifyStage(makeDoc()).view, 'unknown');
		assert.strictEqual(classifyStage({ defaultView: null, querySelectorAll: () => [] }).view, 'unknown');
		assert.strictEqual(classifyStage({ get defaultView() { throw new Error('x'); } }).view, 'unknown');
		assert.strictEqual(classifyStage(null).view, 'unknown');
	});

	it('evidence holds numbers only', () => {
		const { evidence } = classifyStage(makeDoc({ stageKids: nametags(5) }));
		for (const v of Object.values(evidence)) assert.strictEqual(typeof v, 'number');
	});
});

describe('page expression (probe)', () => {
	it('runs the same classifier and lists data-tid names sorted, unique, max 60', () => {
		const tids = Array.from({ length: 80 }, (_, i) => `t-${String(i % 70).padStart(2, '0')}`).map((t) => el(STAGE, { tid: t }));
		const doc = makeDoc({ stageKids: { ...nametags(6), '[data-tid]': tids } });
		const r = JSON.parse(JSON.stringify(vm.runInNewContext(PAGE_EXPRESSION, { document: doc, Array, Set, Math, String, Number, JSON })));
		assert.strictEqual(r.view, 'gallery');
		assert.strictEqual(r.evidence.tids.length, 60);
		assert.deepStrictEqual(r.evidence.tids, [...r.evidence.tids].sort());
		assert.strictEqual(new Set(r.evidence.tids).size, 60);
	});

	it('the probe drops anything that is not a number, a view or a plain data-tid name', () => {
		const { sanitizeStage } = require('../../scripts/probe-recorder-selectors');
		const r = sanitizeStage({ view: 'bad', evidence: { tiles: '3', tids: ['ok-tid', 'Alice Smith <a@b.c>', 7], text: 'secret' } });
		assert.deepStrictEqual(r, { view: 'unknown', evidence: { stage: 0, tiles: 3, videos: 0, shareContent: 0, shareControl: 0, largestMediaPct: 0 }, tids: ['ok-tid'] });
	});
});

describe('skip decision', () => {
	const decide = (o) => ScreenshotAgent.skipsCameraGrid({ option: true, recording: true, stageView: 'gallery', ...o });
	it('skips only with the option on, a recording and the gallery', () => {
		assert.strictEqual(decide({}), true);
		assert.strictEqual(decide({ option: false }), false);
		assert.strictEqual(decide({ option: undefined }), false);
		assert.strictEqual(decide({ recording: false }), false);
		assert.strictEqual(decide({ stageView: 'share' }), false);
		assert.strictEqual(decide({ stageView: 'unknown' }), false);
	});

	const cap = (over) => {
		const shots = [];
		let skipped = 0;
		let targets = 0;
		const c = new ScreenshotCapturer({
			getTarget: () => { targets++; return null; },
			onShot: (j) => shots.push(j),
			getElapsed: () => 1,
			onSkip: () => skipped++,
			...over,
		});
		return { c, shots, get skipped() { return skipped; }, get targets() { return targets; } };
	};

	it('a skipped timed tick takes no picture and is counted', async () => {
		const t = cap({ shouldSkip: () => true });
		assert.strictEqual(await t.c.captureOnce(), false);
		assert.strictEqual(t.skipped, 1);
		assert.strictEqual(t.targets, 0);
	});

	it('a tick that is not skipped goes on to capture; a throwing check never stops it', async () => {
		const a = cap({ shouldSkip: () => false });
		await a.c.captureOnce();
		assert.strictEqual(a.skipped, 0);
		assert.strictEqual(a.targets, 1);
		const b = cap({ shouldSkip: () => { throw new Error('x'); } });
		await b.c.captureOnce();
		assert.strictEqual(b.targets, 1);
	});

	it('manual captures do not go through captureOnce: the agent never asks shouldSkip for them', () => {
		const src = fs.readFileSync(path.join(__dirname, '..', '..', 'app', 'plugins', 'recorder', 'snap', 'tool.js'), 'utf8');
		assert.ok(!/shouldSkip|skipsCameraGrid/.test(src));
	});
});

describe('IPC and manager', () => {
	it('validStageView accepts the three views and maps anything else to unknown', () => {
		assert.deepStrictEqual(['gallery', 'share', 'unknown', 'x', 5, null, undefined, {}].map(validStageView), ['gallery', 'share', 'unknown', 'unknown', 'unknown', 'unknown', 'unknown', 'unknown']);
	});

	describe('RecorderManager', () => {
		const electronPath = require.resolve('electron');
		const managerPath = require.resolve('../../app/plugins/recorder/index');
		let ipc;
		let base;
		let main;
		let manager;
		const emit = (channel, payload) => ipc.emit(channel, { sender: main }, payload);
		beforeEach(() => {
			ipc = new EventEmitter();
			ipc.handle = () => {};
			require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: { globalShortcut: { register: () => true }, ipcMain: ipc, Notification: { isSupported: () => false } } };
			base = fs.mkdtempSync(path.join(os.tmpdir(), 'recorder-stage-'));
			main = Object.assign(new EventEmitter(), { id: 1, isDestroyed: () => false, send() {} });
			delete require.cache[managerPath];
			const Manager = require(managerPath);
			manager = new Manager({ recorder: { enabled: true, saveDir: base, screenshotsSkipCameras: true } }, { getMainWebContents: () => main, setTrayStatus() {} });
			manager.initialize();
			emit('plugin:recorder:register', main);
		});
		afterEach(async () => {
			if (manager.isRecording()) await manager.stop();
			delete require.cache[managerPath];
			delete require.cache[electronPath];
			fs.rmSync(base, { recursive: true, force: true });
		});

		it('reports the camera grid only while recording, resets on stop and restart', async () => {
			emit('plugin:recorder:meta', { stageView: 'gallery' });
			assert.strictEqual(manager.getLiveState().cameraGridSkipping, false); // not recording: meta is ignored
			manager.start();
			emit('plugin:recorder:meta', { stageView: 'gallery' });
			assert.strictEqual(manager.getLiveState().cameraGridSkipping, true);
			assert.strictEqual(manager.getLiveState().screenshotsSkipCameras, true);
			emit('plugin:recorder:meta', { stageView: 'bogus' });
			assert.strictEqual(manager.getLiveState().cameraGridSkipping, false);
			emit('plugin:recorder:meta', { stageView: 'gallery' });
			await manager.stop();
			assert.strictEqual(manager.getLiveState().cameraGridSkipping, false);
			manager.start();
			assert.strictEqual(manager.getLiveState().cameraGridSkipping, false);
			assert.strictEqual(manager.getLiveState().skippedCameraShots, 0);
		});
	});
});
