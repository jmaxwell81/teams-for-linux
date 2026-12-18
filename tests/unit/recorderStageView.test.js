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
const { validStageView, validStageEvidence } = require('../../app/plugins/recorder/recorderIpc');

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
const TILE = sel.list('stageTiles')[0];
const NAMETAG = sel.list('stageNameTag')[0];
const nametags = (n) => ({ [TILE]: Array.from({ length: n }, (_, i) => tile(i)) });
const realNameTags = (n) => ({ [NAMETAG]: Array.from({ length: n }, (_, i) => tile(i)) });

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

	it('no stage element: the window stands in for it (stageFallback), so a grid is still found', () => {
		const r = classifyStage(makeDoc({ noStage: true, docKids: nametags(8) }));
		assert.strictEqual(r.view, 'gallery');
		assert.strictEqual(r.evidence.stage, 0);
		assert.strictEqual(r.evidence.stageFallback, 1);
	});

	it('no stage element and one big video is not a gallery (45% limit)', () => {
		const big = el({ left: 0, top: 0, width: 1200, height: 700 }, { tag: 'video' }); // 58% of the window
		assert.notStrictEqual(classifyStage(makeDoc({ noStage: true, docKids: { video: [big], ...nametags(5) } })).view, 'gallery');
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

describe('geometry and selector-free signals', () => {
	// Boxes with no data-tid anywhere: only the "*" listing of the stage knows them.
	const box = (left, top, w, h, tag = 'div') => el({ left, top, width: w, height: h }, { tag });
	const gridBoxes = (n, w = 380, h = 300) => Array.from({ length: n }, (_, i) => box(10 + (i % 4) * (w + 10), 110 + Math.floor(i / 4) * (h + 10), w, h));
	const withAny = (any, more = {}) => classifyStage(makeDoc({ stageKids: { '*': any, ...more } }));

	it('gallery by geometry alone: 6 equal boxes, no selector matches', () => {
		const r = withAny(gridBoxes(6));
		assert.strictEqual(r.view, 'gallery');
		assert.strictEqual(r.evidence.gridTiles, 6);
		assert.ok(r.evidence.gridCoveragePct >= 40);
		assert.strictEqual(r.evidence.tiles, 0);
	});

	it('sizes within 25% still group; wrappers at the same position count once; nested boxes do not', () => {
		const odd = [box(10, 110, 380, 300), box(400, 110, 330, 280), box(790, 110, 400, 310), box(1200, 110, 360, 290), box(10, 110, 380, 300), box(20, 120, 100, 100)];
		assert.strictEqual(withAny(odd).evidence.gridTiles, 4);
	});

	it('all cameras: 4 <video> elements are a gallery', () => {
		const videos = gridBoxes(4).map((v) => Object.assign(v, { tagName: 'VIDEO' }));
		const r = withAny(videos, { video: videos });
		assert.strictEqual(r.view, 'gallery');
		assert.strictEqual(r.evidence.videos, 4);
	});

	it('3 cameras beside nothing else: videos >= 3 is a gallery', () => {
		const videos = [0, 1, 2].map((i) => box(i * 500, 100, 480, 360, 'video'));
		assert.strictEqual(withAny([], { video: videos }).view, 'gallery');
	});

	it('avatars only: 6 name tags and no video is a gallery', () => {
		assert.strictEqual(classifyStage(makeDoc({ stageKids: nametags(6) })).view, 'gallery');
	});

	it('mixed: one camera and 3 avatar tiles is a gallery', () => {
		const cam = box(0, 100, 600, 400, 'video');
		const r = classifyStage(makeDoc({ stageKids: { video: [cam], [NAMETAG]: realNameTags(3)[NAMETAG] } }));
		assert.strictEqual(r.view, 'gallery');
		assert.strictEqual(r.evidence.nameTags, 3);
	});

	it('one camera and 2 avatar tiles is unknown', () => {
		const cam = box(0, 100, 600, 400, 'video');
		assert.strictEqual(classifyStage(makeDoc({ stageKids: { video: [cam], [NAMETAG]: realNameTags(2)[NAMETAG] } })).view, 'unknown');
	});

	it('share with a filmstrip: small boxes beside a big video are not a gallery', () => {
		const content = box(0, 100, 1300, 700, 'video');
		const strip = [0, 1, 2, 3].map((i) => box(1320, 100 + i * 170, 240, 160));
		const r = withAny(strip, { video: [content] });
		assert.notStrictEqual(r.view, 'gallery');
		assert.strictEqual(r.evidence.gridTiles, 4);
		assert.ok(r.evidence.gridCoveragePct < 40);
	});

	it('single spotlight and an empty page are unknown', () => {
		assert.strictEqual(withAny([box(0, 100, 1500, 700, 'video')], { video: [box(0, 100, 1500, 700, 'video')] }).view, 'unknown');
		const r = classifyStage(makeDoc());
		assert.strictEqual(r.view, 'unknown');
		assert.strictEqual(r.evidence.gridTiles, 0);
	});

	it('a Stop sharing control wins over a perfect grid', () => {
		const stop = box(700, 10, 90, 30);
		const r = classifyStage(makeDoc({ stageKids: { '*': gridBoxes(6) }, docKids: { [sel.list('shareControl')[0]]: [stop] } }));
		assert.strictEqual(r.view, 'share');
		assert.strictEqual(r.evidence.shareControl, 1);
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
		assert.deepStrictEqual(r, { view: 'unknown', evidence: { stage: 0, stageFallback: 0, tiles: 3, videos: 0, canvases: 0, nameTags: 0, largestMediaPct: 0, gridTiles: 0, gridCoveragePct: 0, shareContent: 0, shareControl: 0 }, tids: ['ok-tid'] });
	});
});

describe('meta.json keeps the view and the skipped count', () => {
	it('stores view on timed shots (shots and transcript row), ignores a bogus one, counts skips', () => {
		const { RecorderSession } = require('../../app/plugins/recorder/session');
		const base = fs.mkdtempSync(path.join(os.tmpdir(), 'recorder-stagemeta-'));
		try {
			const s = new RecorderSession({ baseDir: base });
			s.addShot(Buffer.from('a'), 1000, { inline: true, view: 'share' });
			s.addShot(Buffer.from('b'), 2000, { inline: true, view: 'bogus' });
			s.addShot(Buffer.from('c'), 3000, { inline: true });
			s.countSkippedCameraShot();
			s.countSkippedCameraShot();
			s.checkpoint();
			const meta = JSON.parse(fs.readFileSync(path.join(s.dir, 'meta.json'), 'utf8'));
			assert.deepStrictEqual(meta.shots.map((x) => x.view), ['share', undefined, undefined]);
			assert.strictEqual(meta.skippedCameraShots, 2);
			assert.strictEqual(meta.transcript.find((e) => e.source === 'shot').view, 'share');
			// a deleted shot leaves the others (and their view) alone
			const { removeShotFromFinishedRecording } = require('../../app/plugins/recorder/snap/store');
			meta.state = 'finished';
			fs.writeFileSync(path.join(s.dir, 'meta.json'), JSON.stringify(meta));
			const uid = meta.transcript.find((e) => e.source === 'shot' && e.view === 'share').uid;
			const other = meta.transcript.filter((e) => e.source === 'shot' && e.uid !== uid);
			assert.strictEqual(removeShotFromFinishedRecording({ folder: s.dir, saveDir: base, uid }).ok, true);
			assert.strictEqual(JSON.parse(fs.readFileSync(path.join(s.dir, 'meta.json'), 'utf8')).shots.length, 2);
			assert.strictEqual(other.length, 2);
		} finally {
			fs.rmSync(base, { recursive: true, force: true });
		}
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

	it('validStageEvidence keeps only known keys as small non-negative integers and drops the rest', () => {
		assert.strictEqual(validStageEvidence(null), null);
		assert.strictEqual(validStageEvidence('x'), null);
		assert.strictEqual(validStageEvidence([1]), null);
		const r = validStageEvidence({ tiles: 6, videos: -1, gridTiles: 2.5, largestMediaPct: 101, gridCoveragePct: 80, nameTags: '3', shareControl: 1, secret: 'Alice', tids: ['a'] });
		assert.deepStrictEqual(r, { stage: 0, stageFallback: 0, tiles: 6, videos: 0, canvases: 0, nameTags: 0, largestMediaPct: 0, gridTiles: 0, gridCoveragePct: 80, shareContent: 0, shareControl: 1 });
		assert.ok(!('secret' in r) && !('tids' in r));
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

		it('exposes the stage evidence in the live state', async () => {
			manager.start();
			emit('plugin:recorder:meta', { stageEvidence: { tiles: 6, videos: 4, gridTiles: 6, junk: 'x' }, stageView: 'gallery' });
			const live = manager.getLiveState();
			assert.strictEqual(live.stageView, 'gallery');
			assert.deepStrictEqual([live.stageEvidence.tiles, live.stageEvidence.videos, live.stageEvidence.gridTiles], [6, 4, 6]);
			assert.ok(!('junk' in live.stageEvidence));
			await manager.stop();
			assert.strictEqual(manager.getLiveState().stageEvidence, null);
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

describe('selectors seen in a live call', () => {
	it('the stage is MixedStage-wrapper and a tile is calling-participant-stream, avatar or name tag', () => {
		assert.strictEqual(sel.list('stage')[0], '[data-tid="MixedStage-wrapper"]');
		for (const s of ['[data-cid="calling-participant-stream"]', '[data-tid="participant-avatar"]', '[data-tid="participant-info-nametag"]']) assert.ok(sel.list('stageTiles').includes(s), s);
	});
	it('a tile that matches several selectors is counted once (max per selector, not the union)', () => {
		const streams = Array.from({ length: 4 }, (_, i) => tile(i));
		const avatars = Array.from({ length: 5 }, (_, i) => tile(i + 4));
		const r = classifyStage(makeDoc({ stageKids: { [sel.list('stageTiles')[0]]: streams, [sel.list('stageTiles')[1]]: avatars, [sel.list('stageNameTag')[0]]: avatars } }));
		assert.strictEqual(r.evidence.tiles, 5);
		assert.strictEqual(r.view, 'gallery');
	});
});
