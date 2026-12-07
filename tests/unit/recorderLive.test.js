'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { windowRows, throttle, MAX_ROWS, MAX_TEXT } = require('../../app/recorder/liveSnapshot');

describe('live transcript rows', () => {
	it('keeps the last MAX_ROWS rows and cuts long text', () => {
		const transcript = Array.from({ length: MAX_ROWS + 50 }, (_, i) => ({ timestamp: i * 1000, author: `A${i}`, text: 'x'.repeat(MAX_TEXT + 10) }));
		const rows = windowRows(transcript);
		assert.strictEqual(rows.length, MAX_ROWS);
		assert.strictEqual(rows[0].author, 'A50');
		assert.strictEqual(rows[0].text.length, MAX_TEXT);
		assert.strictEqual(rows[0].elapsed, '00:50');
	});

	it('labels the source, defaulting to caption', () => {
		const rows = windowRows([{ elapsed: '00:01', author: 'Ann', text: 'hi' }, { elapsed: '00:02', author: 'Bob', text: 'yo', source: 'chat' }]);
		assert.deepStrictEqual(rows.map((r) => r.source), ['caption', 'chat']);
	});
});

describe('throttle', () => {
	function clock() {
		const c = { t: 0, timers: [] };
		c.now = () => c.t;
		c.setTimer = (fn, ms) => { const timer = { fn, at: c.t + ms }; c.timers.push(timer); return timer; };
		c.clearTimer = (timer) => { c.timers = c.timers.filter((x) => x !== timer); };
		c.advance = (ms) => {
			c.t += ms;
			for (const timer of c.timers.filter((x) => x.at <= c.t)) { c.clearTimer(timer); timer.fn(); }
		};
		return c;
	}

	it('fires at once, then at most once per window with a trailing call', () => {
		const c = clock();
		let n = 0;
		const call = throttle(() => n++, 1000, c);
		call(); call(); call();
		assert.strictEqual(n, 1);
		c.advance(999);
		assert.strictEqual(n, 1);
		c.advance(1);
		assert.strictEqual(n, 2);
		c.advance(5000);
		assert.strictEqual(n, 2);
		call();
		assert.strictEqual(n, 3);
	});

	it('flush fires now and drops the pending timer', () => {
		const c = clock();
		let n = 0;
		const call = throttle(() => n++, 1000, c);
		call(); call();
		call.flush();
		assert.strictEqual(n, 2);
		c.advance(2000);
		assert.strictEqual(n, 2);
	});
});

describe('RecorderManager live state', () => {
	const electronPath = require.resolve('electron');
	const managerPath = require.resolve('../../app/recorder/index');
	let base;
	let main;
	let ipc;

	const sender = () => {
		const s = new EventEmitter();
		s.id = 1; s.sent = [];
		s.isDestroyed = () => false;
		s.send = (channel, payload) => s.sent.push([channel, payload]);
		return s;
	};

	beforeEach(() => {
		ipc = new EventEmitter();
		ipc.handle = () => {};
		require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: { globalShortcut: { register: () => true }, ipcMain: ipc, Notification: { isSupported: () => false }, shell: {} } };
		base = fs.mkdtempSync(path.join(os.tmpdir(), 'recorder-live-'));
		main = sender();
		delete require.cache[managerPath];
	});
	afterEach(() => {
		delete require.cache[managerPath];
		delete require.cache[electronPath];
		fs.rmSync(base, { recursive: true, force: true });
	});

	it('reports rows while recording, on stop keeps them, and applies audio live', async () => {
		const Manager = require(managerPath);
		const config = { recorder: { enabled: true, saveDir: base, screenshots: false, audio: false } };
		const live = [];
		const manager = new Manager(config, { getMainWebContents: () => main, onLive: (s) => live.push(s) });
		manager.initialize();
		assert.strictEqual(manager.getLiveState().recording, false);
		ipc.emit('recorder:register', { sender: main });
		manager.start();
		assert.strictEqual(live.at(-1).recording, true);
		ipc.emit('recorder:captions', { sender: main }, { rows: [{ author: 'Ann', text: 'Hello team' }] });
		const state = manager.getLiveState();
		assert.deepStrictEqual(state.rows.map((r) => [r.author, r.text, r.source]), [['Ann', 'Hello team', 'caption']]);
		assert.strictEqual(state.audio, false);

		config.recorder.audio = true;
		manager.reconfigure();
		assert.deepStrictEqual(main.sent.at(-1)[1].action, 'audio');
		assert.strictEqual(main.sent.at(-1)[1].audio, true);

		await manager.stop();
		const done = manager.getLiveState();
		assert.strictEqual(done.recording, false);
		assert.strictEqual(done.rows.length, 1);
		assert.ok(done.folder);
		assert.strictEqual(live.at(-1).recording, false);
	});
});

describe('RecorderLivePanel wiring', () => {
	it('lists every IPC channel it handles and allow-lists them', () => {
		const source = fs.readFileSync(path.join(__dirname, '..', '..', 'app', 'recorder', 'livePanel.js'), 'utf8');
		const handled = [...source.matchAll(/ipcMain\.handle\("(recorder-live:[a-z-]+)"/g)].map((m) => m[1]).sort();
		const electronPath = require.resolve('electron');
		require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: { ipcMain: {}, shell: {}, WebContentsView: class {}, globalShortcut: {}, nativeTheme: { on() {} } } };
		const { CHANNELS, OPTIONS } = require('../../app/recorder/livePanel');
		delete require.cache[electronPath];
		assert.deepStrictEqual([...CHANNELS].sort(), handled);
		const { allowedChannels } = require('../../app/security/ipcValidator');
		for (const c of CHANNELS) assert.ok(allowedChannels.has(c), c);
		assert.ok(OPTIONS.screenshotIntervalSec.valid(5) && !OPTIONS.screenshotIntervalSec.valid(0) && !OPTIONS.audio.valid('yes'));
	});
});
