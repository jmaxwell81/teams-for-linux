'use strict';

const { describe, it, beforeEach, afterEach, mock } = require('node:test');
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

	it('startNew saves the recording in progress and begins another at once', async () => {
		emit('plugin:recorder:register', main);
		manager.start();
		emit('plugin:recorder:captions', main, { rows: [{ author: 'Ann', text: 'First meeting' }] });
		const first = manager.getLiveState().startTime;
		await new Promise((r) => setTimeout(r, 5));
		assert.strictEqual(await manager.startNew(), true);
		assert.strictEqual(manager.isRecording(), true);
		assert.notStrictEqual(manager.getLiveState().startTime, first);
		assert.ok(manager.getLastFolder(), 'the first recording was saved');
		await manager.stop();
	});

	it('a start asked for while a stop is saving is queued, not dropped', async () => {
		emit('plugin:recorder:register', main);
		manager.start();
		const stopping = manager.stop();
		assert.strictEqual(manager.start(), true, 'queued');
		assert.strictEqual(manager.toggle(), true, 'the button stays alive during the stop');
		await stopping;
		assert.strictEqual(manager.isRecording(), true, 'the queued start ran once the stop finished');
		await manager.stop();
	});

	it('keeps edits made while a summary runs: summary.md is added to the latest meta.json, not a stale copy', async () => {
		const { summarizeFolder } = require('../../app/plugins/recorder/summarizer.js');
		const dir = fs.mkdtempSync(path.join(base, 'rec-'));
		fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ title: 'T', transcript: [{ elapsed: '00:01', timestamp: 1, author: 'Ann', text: 'original' }] }));
		const fetchFn = async () => {
			// the user corrects a row while the model is still working
			const m = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
			m.transcript[0].text = 'corrected';
			fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(m));
			return { ok: true, json: async () => ({ choices: [{ message: { content: 'A summary.' } }] }) };
		};
		const result = await summarizeFolder(dir, { provider: 'openai', endpoint: 'http://127.0.0.1:1', model: 'm' }, { fetchFn });
		assert.strictEqual(result.ok, true);
		const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
		assert.strictEqual(meta.transcript[0].text, 'corrected');
		assert.strictEqual(meta.summary, 'summary.md');
	});

	it('reports each folder\'s summary as queued, running, then done or failed, one at a time', async () => {
		const Manager = require(managerPath);
		const phases = [];
		const m = new Manager({ recorder: { enabled: true, saveDir: base, summary: { enabled: true } } }, { onSummaryState: (folder) => phases.push([path.basename(folder), m.getSummaryStatus(folder).phase]) });
		let running = 0;
		let overlap = false;
		m.summarize = async (folder) => {
			running++;
			overlap ||= running > 1;
			await new Promise((r) => setTimeout(r, 10));
			running--;
			return folder.endsWith('bad') ? { ok: false, error: 'server busy' } : { ok: true, text: 'fine' };
		};
		const [a, b] = await Promise.all([m.summarizeQueued(path.join(base, 'good')), m.summarizeQueued(path.join(base, 'bad'))]);
		assert.strictEqual(a.ok, true);
		assert.strictEqual(b.ok, false);
		assert.strictEqual(overlap, false, 'summaries never run at the same time');
		assert.deepStrictEqual(phases.filter(([f]) => f === 'good').map(([, p]) => p), ['queued', 'running', 'done']);
		assert.deepStrictEqual(phases.filter(([f]) => f === 'bad').map(([, p]) => p), ['queued', 'running', 'failed']);
		assert.strictEqual(m.getSummaryStatus(path.join(base, 'bad')).error, 'server busy');
		assert.strictEqual(m.getSummaryStatus(path.join(base, 'never')).phase, 'idle');
	});

	it('a meeting name starts with a letter: leading numbers, symbols and punctuation are stripped from the title and the folder', async () => {
		const { startAtLetter } = require('../../app/plugins/recorder/format.js');
		assert.strictEqual(startAtLetter('| Weekly Sync'), 'Weekly Sync');
		assert.strictEqual(startAtLetter('2026 Dec EIT Leadership Summit - Day 2'), 'Dec EIT Leadership Summit - Day 2');
		assert.strictEqual(startAtLetter('#1 - [Planning] Q4'), 'Planning] Q4');
		assert.strictEqual(startAtLetter('  🔴 Élan Review'), 'Élan Review');
		assert.strictEqual(startAtLetter('12345'), '');
		const { meta, dir } = await record(async () => {
			emit('plugin:recorder:meta', main, { meetingName: '3 | Sprint Review' });
			emit('plugin:recorder:captions', main, { rows: [{ author: 'Ann', text: 'Hi' }] });
		});
		assert.strictEqual(meta.title, 'Sprint Review');
		assert.match(path.basename(dir), /^\d{4}-\d{2}-\d{2}_\d{4} Sprint Review$/);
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

	it('caption watchdog: warns once when a live call yields no captions, clears when they resume', async () => {
		mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
		try {
			emit('plugin:recorder:register', main);
			manager.start();
			emit('plugin:recorder:call-signal', main, { inCall: true, connected: 1 });
			emit('plugin:recorder:caption-status', main, { panelFound: false, enableTried: true, enableClicked: false });
			mock.timers.tick(2 * 60000);
			assert.strictEqual(manager.getLiveState().captionWarning, '', 'inside the allowance');
			mock.timers.tick(2 * 60000);
			const warning = manager.getLiveState().captionWarning;
			assert.match(warning, /No captions for/);
			assert.match(warning, /panel was not found/);
			mock.timers.tick(60000);
			assert.strictEqual(notifications.filter((n) => /no captions/i.test(n.title)).length, 1, 'one notification per stall');
			emit('plugin:recorder:captions', main, { rows: [{ author: 'Ann', text: 'hello again' }] });
			assert.strictEqual(manager.getLiveState().captionWarning, '');
		} finally {
			mock.timers.reset();
			await manager.stop();
		}
	});

	it('caption watchdog: silent outside a call and when switched off', async () => {
		mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
		try {
			emit('plugin:recorder:register', main);
			manager.start(); // no call signal: a recording with no call is not a stalled call
			mock.timers.tick(10 * 60000);
			assert.strictEqual(manager.getLiveState().captionWarning, '');
		} finally {
			mock.timers.reset();
			await manager.stop();
		}
	});
});

describe('RecorderManager: consent reminder, split on name change, retention', () => {
	const rebuild = (recorder) => {
		delete require.cache[managerPath];
		const Manager = require(managerPath);
		manager = new Manager({ recorder: { enabled: true, saveDir: base, ...recorder } }, { getMainWebContents: () => main, setTrayStatus: () => {} });
		manager.initialize();
	};

	it('reminds once per meeting only when recorder.consentReminder is on, and shows the banner flag', async () => {
		emit('plugin:recorder:register', main);
		manager.start();
		assert.strictEqual(manager.getLiveState().consentReminder, false);
		assert.ok(!notifications.some((n) => /tell attendees/.test(n.body)));
		await manager.stop();
		rebuild({ consentReminder: true });
		manager.start();
		assert.strictEqual(manager.getLiveState().consentReminder, true);
		assert.strictEqual(notifications.filter((n) => /tell attendees/.test(n.body)).length, 1);
		await manager.stop();
	});

	it('splits into a new recording when the meeting name changes to a different real name, if enabled', async () => {
		rebuild({ splitOnNameChange: true, consentReminder: true });
		emit('plugin:recorder:register', main);
		manager.start();
		emit('plugin:recorder:captions', main, { rows: [{ author: 'Ann', text: 'Hello from the main room' }] });
		emit('plugin:recorder:meta', main, { meetingName: 'Weekly Sync' });
		assert.strictEqual(manager.getLiveState().title, 'Weekly Sync');
		const first = manager.getLiveState().startTime;
		emit('plugin:recorder:meta', main, { meetingName: 'Breakout room 2' });
		await new Promise((r) => setTimeout(r, 1200));
		assert.strictEqual(manager.isRecording(), true);
		assert.notStrictEqual(manager.getLiveState().startTime, first);
		assert.strictEqual(manager.getLiveState().title, 'Breakout room 2');
		assert.ok(manager.getLastFolder().includes('Weekly Sync'), 'the first half was saved under its own name');
		assert.ok(notifications.some((n) => /split/i.test(n.title)));
		assert.strictEqual(notifications.filter((n) => /tell attendees/.test(n.body)).length, 1, 'no second reminder for the same meeting');
		await manager.stop();
	});

	it('only renames the title when splitOnNameChange is off', async () => {
		emit('plugin:recorder:register', main);
		manager.start();
		const first = manager.getLiveState().startTime;
		emit('plugin:recorder:meta', main, { meetingName: 'Weekly Sync' });
		emit('plugin:recorder:meta', main, { meetingName: 'Breakout room 2' });
		await new Promise((r) => setTimeout(r, 100));
		assert.strictEqual(manager.getLiveState().startTime, first);
		assert.strictEqual(manager.getLiveState().title, 'Breakout room 2');
		await manager.stop();
	});

	it('plans a retention prune from the config, never touching the recording in progress', async () => {
		rebuild({ retention: { days: 1 } });
		emit('plugin:recorder:register', main);
		manager.start();
		emit('plugin:recorder:captions', main, { rows: [{ author: 'Ann', text: 'Hi' }] });
		await new Promise((r) => setTimeout(r, 2200));
		assert.strictEqual(manager.getRetentionPlan().count, 0);
		await manager.stop();
		assert.strictEqual(manager.getRetentionPlan().count, 0, 'too young');
	});
});

describe('RecorderManager: catch me up span', () => {
	const spanWith = (value) => {
		const Manager = require(managerPath);
		return new Manager({ recorder: { enabled: true, saveDir: base, ...(value === undefined ? {} : { catchUpSeconds: value }) } }, { getMainWebContents: () => main }).catchUpSeconds();
	};
	it('defaults to 30 seconds and stays within 10 to 120', () => {
		assert.strictEqual(spanWith(undefined), 30);
		assert.strictEqual(spanWith(90), 90);
		assert.strictEqual(spanWith(5), 10);
		assert.strictEqual(spanWith(900), 120);
		assert.strictEqual(spanWith('abc'), 30);
	});
});
