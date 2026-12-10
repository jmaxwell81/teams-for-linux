'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { windowRows, withShotSrc, throttle, MAX_ROWS, MAX_TEXT } = require('../../app/plugins/recorder/liveSnapshot');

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
	const managerPath = require.resolve('../../app/plugins/recorder/index');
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
		ipc.emit('plugin:recorder:register', { sender: main });
		manager.start();
		assert.strictEqual(live.at(-1).recording, true);
		ipc.emit('plugin:recorder:captions', { sender: main }, { rows: [{ author: 'Ann', text: 'Hello team' }] });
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
		const source = fs.readFileSync(path.join(__dirname, '..', '..', 'app', 'plugins', 'recorder', 'livePanel.js'), 'utf8');
		const handled = [...source.matchAll(/ipcMain\.handle\("(plugin:recorder:local-live-[a-z-]+)"/g)].map((m) => m[1]).sort();
		const electronPath = require.resolve('electron');
		require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: { ipcMain: {}, shell: {}, WebContentsView: class {}, globalShortcut: {}, nativeTheme: { on() {} } } };
		const { CHANNELS, OPTIONS } = require('../../app/plugins/recorder/livePanel');
		delete require.cache[electronPath];
		assert.deepStrictEqual([...CHANNELS].sort(), handled);
		const { validateIpcChannel, setPluginActive } = require('../../app/security/ipcValidator');
		setPluginActive('recorder', true);
		for (const c of CHANNELS) assert.ok(validateIpcChannel(c), c);
		setPluginActive('recorder', false);
		assert.ok(OPTIONS.screenshotIntervalSec.valid(5) && !OPTIONS.screenshotIntervalSec.valid(0) && !OPTIONS.audio.valid('yes'));
	});
});

describe('catch me up', () => {
	const { catchUp } = require('../../app/plugins/recorder/summarizer');
	it('sends only the given rows to the configured model and returns its bullets', async () => {
		let sent;
		const fetchFn = async (url, init) => {
			sent = { url, body: JSON.parse(init.body) };
			return { ok: true, json: async () => ({ choices: [{ message: { content: '<think>x</think>- one\n- two' } }] }) };
		};
		const text = await catchUp([{ elapsed: '01:00', author: 'Ann', text: 'ship it friday' }], { provider: 'openai', endpoint: 'http://127.0.0.1:8082/v1', model: 'm' }, 120, { fetchFn });
		assert.strictEqual(text, '- one\n- two');
		assert.strictEqual(sent.url, 'http://127.0.0.1:8082/v1/chat/completions');
		assert.match(sent.body.messages[0].content, /last 120 seconds[\s\S]*Ann: ship it friday/);
	});
	it('says so when nothing was said in the window', async () => {
		await assert.rejects(catchUp([], { provider: 'openai', endpoint: 'http://127.0.0.1:8082' }, 60, { fetchFn: async () => ({}) }), /nothing was said in the last 60 seconds/);
	});
});

describe('recording list', () => {
	const { listRecordings } = require('../../app/plugins/recorder/search');
	const mk = (root, name, meta) => {
		fs.mkdirSync(path.join(root, name));
		fs.writeFileSync(path.join(root, name, 'meta.json'), JSON.stringify(meta));
	};
	it('lists the newest N with dates and attendees, and filters by title, attendee or date', () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reclist-'));
		mk(root, '2026-12-05_0900 Standup', { title: 'ServiceNow Team Standup', recordedAt: '2026-12-05T15:00:00Z', duration: 600000, participants: ['Don McMullen', 'Joel Maxwell'], transcript: [{}, {}] });
		mk(root, '2026-12-06_1000 Planning', { title: 'Sprint Planning', recordedAt: '2026-12-06T16:00:00Z', duration: 1800000, participants: ['Tin Ha'], transcript: [] });
		mk(root, '2026-12-07_0836 Calls Echo', { title: 'Calls | Echo', recordedAt: '2026-12-07T14:36:00Z', duration: 70000, participants: [], summary: 'summary.md', transcript: [] });
		fs.mkdirSync(path.join(root, 'not-a-recording'));
		const all = listRecordings(root, { limit: 2 });
		assert.deepStrictEqual(all.map((r) => r.folder), ['2026-12-07_0836 Calls Echo', '2026-12-06_1000 Planning']);
		assert.strictEqual(all[0].summary, true);
		assert.deepStrictEqual(listRecordings(root, { query: 'standup' }).map((r) => r.minutes), [10]);
		assert.strictEqual(listRecordings(root, { query: 'don' }).length, 1);
		assert.strictEqual(listRecordings(root, { query: '2026-12-06' })[0].title, 'Sprint Planning');
		assert.strictEqual(listRecordings(root, { query: 'don planning' }).length, 0);
	});
});

describe('live panel screenshot rows', () => {
	const shot = (file, extra = {}) => ({ uid: 'u1', elapsed: '00:05', timestamp: 5000, author: 'Screenshot', text: 'cap', source: 'shot', images: [{ file }], ...extra });

	it('builds a file URL inside the folder only for names this recorder writes', () => {
		const good = withShotSrc(windowRows([shot('manual-0001.png'), shot('manual-12345.webp')]), '/tmp/rec one');
		assert.strictEqual(good[0].src, 'file:///tmp/rec%20one/manual-0001.png');
		assert.strictEqual(good[1].src, 'file:///tmp/rec%20one/manual-12345.webp');
		const auto = withShotSrc(windowRows([shot('screenshot-0007.jpg', { auto: true, text: '' })]), '/tmp/rec');
		assert.strictEqual(auto[0].src, 'file:///tmp/rec/screenshot-0007.jpg');
		assert.strictEqual(auto[0].auto, true);
		const odd = withShotSrc(windowRows([shot('../../etc/passwd'), shot('manual-1.png'), shot('manual-0001.png/../x.png'), shot('screenshot-1.jpg'), shot('screenshot-0001.gif'), shot('screenshot-0001.jpg/../x.jpg'), shot(42), { ...shot('manual-0001.png'), source: 'chat' }]), '/tmp/rec');
		for (const r of odd) {
			assert.strictEqual(r.src, undefined);
			assert.strictEqual(r.shot, undefined);
		}
	});

	it('follows a renamed folder because the URL is built from the current one', () => {
		const rows = windowRows([shot('manual-0001.png')]);
		assert.ok(withShotSrc(rows, '/docs/old')[0].src.includes('/docs/old/'));
		assert.ok(withShotSrc(rows, '/docs/new')[0].src.includes('/docs/new/'));
		assert.strictEqual(withShotSrc(rows, null)[0].src, undefined);
	});

	it('panel CSP allows images from itself and file: and nothing wider', () => {
		const html = fs.readFileSync(path.join(__dirname, '../../app/plugins/recorder/live/panel.html'), 'utf8');
		const csp = html.match(/Content-Security-Policy" content="([^"]+)"/)[1];
		assert.match(csp, /(^|; )img-src 'self' file:(;|$)/);
		assert.match(csp, /default-src 'none'/);
		assert.doesNotMatch(csp, /data:|https?:|\*|unsafe/);
	});
});
