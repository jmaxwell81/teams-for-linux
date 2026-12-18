'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const hub = require('../../app/plugins/appbus/hub');
const { parseActionItems, recordingStarted, recordingEnded, summaryReady, summaryFailed } = require('../../app/plugins/recorder/busEvents');
const { CalendarLink, isGenericName } = require('../../app/plugins/recorder/calendarLink');
const { AppBus } = require('../../app/plugins/appbus/bus');
const { AppBusNode } = require('../../app/plugins/appbus/node');
const { ulid } = require('../../app/plugins/appbus/protocol');
const { validateRules } = require('../../app/plugins/appbus/validator');

const electronPath = require.resolve('electron');
const managerPath = require.resolve('../../app/plugins/recorder/index');
const until = async (fn, ms = 4000) => {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (fn()) return true;
		await new Promise((r) => setTimeout(r, 20));
	}
	return false;
};

let base;
beforeEach(() => {
	base = fs.mkdtempSync(path.join(os.tmpdir(), 'recorder-bus-'));
});
afterEach(() => {
	hub.removeAllListeners();
	delete require.cache[managerPath];
	delete require.cache[electronPath];
	fs.rmSync(base, { recursive: true, force: true });
});

const makeManager = (recorder = {}) => {
	const ipc = new EventEmitter();
	ipc.handle = () => {};
	class Notification { static isSupported() { return true; } show() {} }
	require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: { globalShortcut: { register: () => true }, ipcMain: ipc, Notification } };
	delete require.cache[managerPath];
	const Manager = require(managerPath);
	const m = new Manager({ recorder: { enabled: true, saveDir: base, summary: { enabled: true }, ...recorder } }, {});
	m.initialize();
	return { m, ipc };
};
const folder = (name, meta = {}, summary) => {
	const dir = path.join(base, name);
	fs.mkdirSync(dir);
	fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ transcript: [], ...meta }));
	if (summary) fs.writeFileSync(path.join(dir, 'summary.md'), summary);
	return dir;
};

describe('recorder bus payloads', () => {
	it('parses action items with owner and due date, skips None, Unassigned has no owner', () => {
		const md = '# T\n\n## Decisions\n- x\n\n## Action Items\n- Anna: send the deck (due: Friday)\n- Unassigned: book a room\n- **Bo**: fix login\n- None\n\n## Open Questions\n- Anna: not an action\n';
		assert.deepStrictEqual(parseActionItems(md), [
			{ owner: 'Anna', task: 'send the deck', due: 'Friday' },
			{ owner: '', task: 'book a room', due: '' },
			{ owner: 'Bo', task: 'fix login', due: '' },
		]);
		assert.deepStrictEqual(parseActionItems('## Action Items\n- None\n'), []);
		assert.deepStrictEqual(parseActionItems('no sections'), []);
	});

	it('builds ended from meta.json with the folder basename, names only and a row count', () => {
		const dir = folder('2026-12-10 Standup', { title: 'Standup', startTime: 1000, endTime: 5000, participants: ['Anna', 'Bo'], transcript: [{ text: 'secret words' }, { text: 'more' }] });
		const e = recordingEnded(dir);
		assert.strictEqual(e.type, 'recorder.recording.ended');
		assert.deepStrictEqual(e.data, { folder: '2026-12-10 Standup', title: 'Standup', startedAt: 1000, endedAt: 5000, participants: ['Anna', 'Bo'], rows: 2 });
		assert.ok(!JSON.stringify(e).includes('secret'));
		assert.strictEqual(recordingEnded(path.join(base, 'missing')), null);
	});

	it('builds started, summary.ready (with action items only when parseable) and summary.failed', () => {
		assert.deepStrictEqual(recordingStarted({ title: 'T', startedAt: 7 }), { type: 'recorder.recording.started', data: { title: 'T', startedAt: 7 } });
		const withItems = summaryReady(folder('a', { title: 'A' }, '## Action Items\n- Anna: do it (due: Mon)\n'));
		assert.deepStrictEqual(withItems.data.actionItems, [{ owner: 'Anna', task: 'do it', due: 'Mon' }]);
		assert.strictEqual(withItems.data.folder, 'a');
		assert.strictEqual(withItems.data.summaryPath, path.join(base, 'a', 'summary.md'));
		assert.ok(!('actionItems' in summaryReady(folder('b', {}, '## Summary\n- x\n')).data));
		assert.deepStrictEqual(summaryFailed('/x/y/c', 'boom'), { type: 'recorder.summary.failed', data: { folder: 'c', error: 'boom' } });
	});
});

describe('recorder publishes through the hub', () => {
	it('summary.ready and summary.failed follow the summary result, and recorder.publishToBus=false silences them', async () => {
		const seen = [];
		hub.on('publish', (m) => seen.push(m.type));
		const { m } = makeManager();
		m.summarize = async () => ({ ok: true, text: 'x' });
		await m.summarizeQueued(folder('a', {}, '## Action Items\n- A: b\n'));
		m.summarize = async () => ({ ok: false, error: 'down' });
		await m.summarizeQueued(folder('b'));
		assert.deepStrictEqual(seen, ['recorder.summary.ready', 'recorder.summary.failed']);
		seen.length = 0;
		const off = makeManager({ publishToBus: false }).m;
		off.summarize = async () => ({ ok: true, text: 'x' });
		await off.summarizeQueued(folder('c'));
		assert.deepStrictEqual(seen, []);
	});

	it('is a no-op with no listener (AppBus off)', async () => {
		const { m } = makeManager();
		m.summarize = async () => ({ ok: true, text: 'x' });
		assert.deepStrictEqual((await m.summarizeQueued(folder('a'))).ok, true);
	});

	it('a failing listener never breaks the summary', async () => {
		hub.on('publish', () => {
			throw new Error('bad listener');
		});
		const { m } = makeManager();
		m.summarize = async () => ({ ok: true, text: 'x' });
		assert.strictEqual((await m.summarizeQueued(folder('a'))).ok, true);
	});

	it('start publishes recording.started', () => {
		const seen = [];
		hub.on('publish', (m) => seen.push(m));
		const { m } = makeManager();
		assert.strictEqual(m.start(), true);
		assert.strictEqual(seen[0].type, 'recorder.recording.started');
		assert.ok(seen[0].data.startedAt > 0);
	});
});

describe('calendar linking', () => {
	const ev = (o = {}) => ({ type: 'calendar.event.current', data: { subject: 'Sprint planning', start: Date.now() - 60000, end: Date.now() + 3600000, attendees: ['Anna'], ...o } });

	it('recognises generic meeting names', () => {
		for (const n of ['', 'Meeting', 'Meet now', 'Call with Anna Berg', 'Microsoft Teams Meeting']) assert.ok(isGenericName(n), n);
		for (const n of ['Sprint planning', 'Meeting notes review', 'Callback plan']) assert.ok(!isGenericName(n), n);
	});

	it('picks the subject only inside the window and only for generic names', () => {
		const c = new CalendarLink();
		assert.strictEqual(c.onBusEvent({ type: 'rules.changed', data: {} }), false);
		assert.strictEqual(c.onBusEvent(ev({ subject: '' })), false);
		assert.strictEqual(c.onBusEvent(ev({ end: 1 })), false);
		assert.strictEqual(c.onBusEvent(ev({ start: new Date(Date.now() - 60000).toISOString(), end: new Date(Date.now() + 3600000).toISOString() })), true);
		assert.strictEqual(c.titleFor(Date.now(), 'Call with Anna'), 'Sprint planning');
		assert.strictEqual(c.titleFor(Date.now(), 'Weekly sync'), null);
		assert.strictEqual(c.titleFor(Date.now() + 10 * 3600000, ''), null);
		assert.strictEqual(c.titleFor(Date.now() - 5 * 60000, ''), 'Sprint planning'); // a few minutes early still counts
	});

	it('names a recording that starts in the window, and keeps a real Teams name', () => {
		const { m, ipc } = makeManager();
		hub.emit('event', ev());
		m.start();
		assert.strictEqual(m.getLiveState().title, 'Sprint planning');
		const sender = { id: 1, isDestroyed: () => false, send() {} };
		ipc.emit('plugin:recorder:meta', { sender }, { meetingName: 'Meet now' });
		assert.strictEqual(m.getLiveState().title, 'Sprint planning');
		ipc.emit('plugin:recorder:meta', { sender }, { meetingName: 'Budget review' });
		assert.strictEqual(m.getLiveState().title, 'Budget review');
	});

	it('leaves the title alone with no calendar event', () => {
		const { m } = makeManager();
		m.start();
		assert.strictEqual(m.getLiveState().title, '');
	});
});

describe('AppBus integration', () => {
	let dir;
	const nodes = [];
	afterEach(async () => {
		for (const n of nodes.splice(0)) await n.stop();
	});

	const boot = async (seed) => {
		dir = path.join(base, 'bus');
		const shown = [];
		const received = [];
		const bus = new AppBus({ app: 'teams-ii', version: '1', dataDir: path.join(base, 'data'), busDir: dir, rescanMs: 100, defaults: { ingress: 'notify', egress: 'forward:*' }, types: ['notification.*', 'calendar.event.*', 'recorder.*'], notify: (n) => shown.push(n), onReceive: (e) => received.push(e), log: { warn() {} }, seedRules: seed });
		nodes.push({ stop: () => bus.stop() });
		await bus.start();
		const got = [];
		const peer = new AppBusNode({ app: 'outlook-ii', version: '1', dir, rescanMs: 100, types: ['recorder.*'], log: { warn() {} }, onEvent: (e) => got.push(e) });
		nodes.push(peer);
		await peer.start();
		assert.ok(await until(() => bus.status().peers.some((p) => p.connected) && peer.peers().some((p) => p.connected)));
		return { bus, peer, shown, received, got };
	};
	const env = (type, data) => ({ v: 1, id: ulid(), ts: Date.now(), origin: 'outlook-ii', hops: ['outlook-ii'], type, data, corr: null });

	it('subscribes to command.teams.chat by default: a peer only sends an event to an app that subscribed to its type', async () => {
		dir = path.join(base, 'bus');
		const bus = new AppBus({ app: 'teams-ii', version: '1', dataDir: path.join(base, 'data'), busDir: dir, rescanMs: 100, defaults: { ingress: 'notify', egress: 'forward:*' }, notify: () => {}, onReceive: () => {}, log: { warn() {} } });
		nodes.push({ stop: () => bus.stop() });
		await bus.start();
		const peer = new AppBusNode({ app: 'outlook-ii', version: '1', dir, rescanMs: 100, types: ['recorder.*'], log: { warn() {} }, onEvent: () => {} });
		nodes.push(peer);
		await peer.start();
		assert.ok(await until(() => peer.peers().some((p) => p.connected)));
		const types = peer.peers().find((p) => p.connected).types;
		assert.ok(types.includes('command.teams.chat'), `subscriptions were ${JSON.stringify(types)}`);
		assert.ok(types.includes('calendar.agenda'), `subscriptions were ${JSON.stringify(types)}`);
	});

	it('subscribes to calendar.event.* and passes it to onReceive without any desktop notification', async () => {
		const { bus, peer, shown, received } = await boot();
		assert.ok(bus.status().peers.length > 0);
		assert.ok(peer.peers()[0].types.includes('calendar.event.*'));
		peer.send(env('calendar.event.current', { subject: 'S', start: 1, end: 2 }));
		assert.ok(await until(() => received.length === 1));
		assert.deepStrictEqual(shown, []);
	});

	it('a published recorder event reaches a peer subscribed to recorder.*', async () => {
		const { bus, got } = await boot();
		assert.deepStrictEqual(bus.publish({ type: 'recorder.summary.ready', data: { folder: 'a', title: 'T', summaryPath: '/x' } }).sent, ['outlook-ii']);
		assert.ok(await until(() => got.some((e) => e.type === 'recorder.summary.ready')));
	});

	it('the seeded rule is valid, off by default, and notifies once switched on', async () => {
		const seed = [{ id: 'recorder-summary-ready', enabled: false, stage: 'ingress', priority: 50, when: { type: 'recorder.summary.ready', origin: 'outlook-ii' }, then: [{ set: { title: 'Summary ready: {title}', body: '{summaryPath}' } }, { notify: {} }] }];
		assert.ok(validateRules({ version: 1, rules: seed }).ok);
		const { bus, peer, shown, received } = await boot(seed);
		peer.send(env('recorder.summary.ready', { title: 'T', summaryPath: '/p' }));
		assert.ok(await until(() => received.length === 1));
		assert.deepStrictEqual(shown, []);
		const doc = bus.rulesGet();
		const on = JSON.parse(JSON.stringify(doc.rules));
		on.rules[0].enabled = true;
		on.version = doc.version + 1;
		assert.ok(bus.rulesSet(on, doc.version).ok);
		peer.send(env('recorder.summary.ready', { title: 'T2', summaryPath: '/p' }));
		assert.ok(await until(() => shown.length === 1));
		assert.deepStrictEqual(shown[0], { title: 'outlook-ii: Summary ready: T2', body: '/p' });
	});

	it('an explicit drop rule keeps a non-notification event from onReceive', async () => {
		const seed = [{ id: 'd', stage: 'ingress', when: { type: 'calendar.event.*' }, then: [{ drop: true }] }];
		const { peer, received, bus } = await boot(seed);
		peer.send(env('calendar.event.current', { subject: 'S', start: 1, end: 2 }));
		assert.ok(await until(() => bus.status().counters.ingressDropped === 1));
		assert.deepStrictEqual(received, []);
	});
});

