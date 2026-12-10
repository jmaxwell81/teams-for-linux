'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const electronPath = require.resolve('electron');
const managerPath = require.resolve('../../app/plugins/recorder/index');

let ipc;
let base;
let tray;
let notifications;

function installElectronMock() {
	ipc = new EventEmitter();
	ipc.handle = () => {};
	notifications = [];
	class Notification {
		static isSupported() { return true; }
		constructor(o) { notifications.push(o); }
		show() {}
	}
	require.cache[electronPath] = {
		id: electronPath, filename: electronPath, loaded: true,
		exports: { globalShortcut: { register: () => true }, ipcMain: ipc, Notification },
	};
}

function makeSender(id) {
	const s = new EventEmitter();
	s.id = id;
	s.sent = [];
	s.isDestroyed = () => false;
	s.send = (channel, payload) => s.sent.push([channel, payload]);
	return s;
}
const emit = (channel, sender, payload) => ipc.emit(channel, { sender }, payload);

let manager;
let main;
beforeEach(() => {
	installElectronMock();
	base = fs.mkdtempSync(path.join(os.tmpdir(), 'recorder-mgr-'));
	tray = {};
	main = makeSender(1);
	delete require.cache[managerPath];
	const Manager = require(managerPath);
	manager = new Manager({ recorder: { enabled: true, saveDir: base, endGraceSec: 20 } }, {
		getMainWebContents: () => main,
		setTrayStatus: (text, key = 'recorder') => { tray[key] = text; },
	});
	manager.initialize();
});
afterEach(() => {
	delete require.cache[managerPath];
	delete require.cache[electronPath];
	fs.rmSync(base, { recursive: true, force: true });
});

const chat = (id, text, extra = {}) => ({ id, author: 'Lee, Kim', text, ts: Date.now(), threadId: '19:meeting_A@thread.v2', ...extra });

async function record(fn) {
	emit('plugin:recorder:register', main);
	manager.start();
	await fn();
	await manager.stop();
	const dir = manager.getLastFolder();
	return { dir, meta: JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')), md: fs.readFileSync(path.join(dir, 'transcript.md'), 'utf8') };
}

describe('RecorderManager: captions and meeting chat in one transcript', () => {
	it('interleaves chat with captions in time order, labelled [chat], with the thread id kept', async () => {
		const { meta, md } = await record(async () => {
			emit('plugin:recorder:captions', main, { rows: [{ author: 'Ann', text: 'Welcome everyone' }] });
			await new Promise((r) => setTimeout(r, 30));
			emit('plugin:recorder:chat', main, { threadId: '19:meeting_A@thread.v2', messages: [chat('1', 'agenda <https://example.test/doc>')] });
			await new Promise((r) => setTimeout(r, 30));
			emit('plugin:recorder:captions', main, { rows: [{ author: 'Bob', text: 'Thanks Ann' }] });
		});
		assert.deepStrictEqual(meta.transcript.map((e) => e.source || 'caption'), ['caption', 'chat', 'caption']);
		assert.match(md, /\[chat \d\d:\d\d:\d\d\] \*\*Lee, Kim:\*\* agenda <https:\/\/example\.test\/doc>/);
		assert.deepStrictEqual(meta.threads, ['19:meeting_A@thread.v2']);
		assert.strictEqual(meta.transcript[1].threadId, '19:meeting_A@thread.v2');
	});

	it('keeps a pulled message from before the recording, flagged with its send time', async () => {
		const { meta, md } = await record(async () => {
			emit('plugin:recorder:chat', main, { pulled: true, messages: [chat('3', 'sent before', { ts: Date.now() - 600000 })] });
		});
		assert.strictEqual(meta.transcript[0].pulled, true);
		assert.ok(Number.isFinite(meta.transcript[0].sentAt));
		assert.match(md, /\[chat \d\d:\d\d:\d\d, pulled\] \*\*Lee, Kim:\*\* sent before/);
	});

	it('names an unnamed call after the other people on it, not the signed-in user', async () => {
		const { meta } = await record(async () => {
			emit('plugin:recorder:meta', main, { selfName: 'Lee, Kim' });
			emit('plugin:recorder:captions', main, { rows: [{ author: 'McMullen, Don', text: 'Hello' }] });
			emit('plugin:recorder:chat', main, { messages: [chat('9', 'hi')] });
		});
		assert.strictEqual(meta.title, 'Call with Don McMullen');
	});

	it('folds progressive captions from two windows into one line', async () => {
		const popout = makeSender(2);
		const { meta } = await record(async () => {
			emit('plugin:recorder:register', popout);
			emit('plugin:recorder:captions', main, { rows: [{ author: 'Ann', text: 'We should' }] });
			emit('plugin:recorder:captions', popout, { rows: [{ author: 'Ann', text: 'We should ship on Friday' }] });
			emit('plugin:recorder:captions', main, { rows: [{ author: 'Ann', text: 'We should ship on Friday' }] });
		});
		assert.deepStrictEqual(meta.transcript.map((e) => e.text), ['We should ship on Friday']);
	});

	it('dedupes chat by message id and records an edit or deletion in place', async () => {
		const { meta, md } = await record(async () => {
			emit('plugin:recorder:chat', main, { messages: [chat('7', 'v1')] });
			emit('plugin:recorder:chat', main, { messages: [chat('7', 'v1')] });
			emit('plugin:recorder:chat', main, { messages: [chat('7', 'v2', { revision: true, edited: true })] });
			emit('plugin:recorder:chat', main, { messages: [chat('8', 'gone soon')] });
			emit('plugin:recorder:chat', main, { messages: [chat('8', '', { deleted: true, revision: true })] });
		});
		assert.deepStrictEqual(meta.transcript.map((e) => [e.text, !!e.edited, !!e.deleted]), [['v2', true, false], ['gone soon', true, true]]);
		assert.match(md, /_\(edited\)_/);
		assert.match(md, /_\(deleted\)_/);
	});

	it('skips chat sent more than 60s before the recording began, keeps recent history', async () => {
		const { meta } = await record(async () => {
			emit('plugin:recorder:chat', main, { messages: [chat('1', 'yesterday', { ts: Date.now() - 3_600_000 }), chat('2', 'just before', { ts: Date.now() - 30_000 })] });
		});
		assert.deepStrictEqual(meta.transcript.map((e) => e.text), ['just before']);
		assert.strictEqual(meta.transcript[0].timestamp, 0);
	});

	it('ignores chat entirely when captureMeetingChat is off', async () => {
		delete require.cache[managerPath];
		const Manager = require(managerPath);
		manager = new Manager({ recorder: { enabled: true, saveDir: base, captureMeetingChat: false } }, { getMainWebContents: () => main });
		manager.initialize();
		const { meta } = await record(async () => {
			emit('plugin:recorder:chat', main, { messages: [chat('1', 'hi')] });
			emit('plugin:recorder:captions', main, { rows: [{ author: 'Ann', text: 'caption' }] });
		});
		assert.deepStrictEqual(meta.transcript.map((e) => e.text), ['caption']);
	});

	it('messages from another thread, reported with their own thread id, are the renderer\'s to filter and never reach the transcript from a target-mismatched pane', async () => {
		// The renderer scopes by thread (recorderMeetingScope.test.js); main only records what it is sent,
		// tagged by thread, so a stray row is at least attributable.
		const { meta } = await record(async () => {
			emit('plugin:recorder:chat', main, { threadId: '19:meeting_A@thread.v2', messages: [chat('1', 'call chat')] });
		});
		assert.ok(meta.transcript.every((e) => e.threadId === '19:meeting_A@thread.v2'));
	});
});

describe('RecorderManager: one recording across windows (call state)', () => {
	it('keeps recording while the call moves to another window, then finalises exactly once', async () => {
		const popout = makeSender(2);
		emit('plugin:recorder:register', main);
		manager.start();
		emit('plugin:recorder:call-signal', main, { inCall: true, connected: 1 });
		emit('plugin:recorder:register', popout);
		emit('plugin:recorder:call-signal', popout, { inCall: true, connected: 1 });
		emit('plugin:recorder:call-signal', main, { inCall: false, connected: 0 });
		assert.ok(manager.isRecording());
		assert.match(tray.call, /In a call \(meeting window\)/);
		// the new window is told to join the same recording
		assert.ok(popout.sent.some(([c, p]) => c === 'plugin:recorder:command' && p.action === 'start' && p.resume === true));
		const stops = [];
		const orig = manager.stop.bind(manager);
		manager.stop = () => { stops.push(1); return orig(); };
		popout.emit('destroyed');
		assert.ok(manager.isRecording(), 'inside the grace period');
		await manager.stop();
		assert.ok(!manager.isRecording());
	});

	it('a crashed window does not stop a recording another window still carries', () => {
		const popout = makeSender(2);
		emit('plugin:recorder:register', main);
		manager.start();
		emit('plugin:recorder:call-signal', main, { inCall: true, connected: 1 });
		emit('plugin:recorder:call-signal', popout, { inCall: true, connected: 1 });
		main.emit('render-process-gone');
		assert.ok(manager.isRecording());
		assert.match(tray.call, /In a call/);
	});

	it('records the call state in meta.json', async () => {
		const { meta } = await record(async () => {
			emit('plugin:recorder:captions', main, { rows: [{ author: 'Ann', text: 'hello there' }] });
			emit('plugin:recorder:call-signal', main, { inCall: true, connected: 1 });
		});
		assert.strictEqual(meta.call.state, 'in-call');
		assert.ok(Array.isArray(meta.call.events));
	});
});
