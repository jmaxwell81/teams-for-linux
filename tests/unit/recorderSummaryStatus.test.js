'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const electronPath = require.resolve('electron');
const managerPath = require.resolve('../../app/plugins/recorder/index');
const { progressText } = require('../../app/plugins/recorder/summaryProgress');
const history = require('../../app/plugins/recorder/summaryHistory');
const { summarizeMeta } = require('../../app/plugins/recorder/summarizer');

let base;
let tray;
let hooks;

function make() {
	const ipc = new EventEmitter();
	ipc.handle = () => {};
	class Notification { static isSupported() { return true; } show() {} }
	require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: { globalShortcut: { register: () => true }, ipcMain: ipc, Notification } };
	delete require.cache[managerPath];
	const Manager = require(managerPath);
	const m = new Manager({ recorder: { enabled: true, saveDir: base, summary: { enabled: true } } }, hooks);
	m.initialize();
	return m;
}
const folder = (name) => {
	const dir = path.join(base, name);
	fs.mkdirSync(dir);
	fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ transcript: [] }));
	return dir;
};
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const abortable = (signal) => new Promise((resolve) => signal.addEventListener('abort', () => resolve({ ok: false, error: 'This operation was aborted' })));

beforeEach(() => {
	base = fs.mkdtempSync(path.join(os.tmpdir(), 'recorder-sum-'));
	tray = [];
	hooks = { setTrayStatus: (t, k) => k === 'summary' && tray.push(t), summaryHistoryFile: path.join(base, 'times.json') };
});
afterEach(() => {
	delete require.cache[managerPath];
	delete require.cache[electronPath];
	fs.rmSync(base, { recursive: true, force: true });
});

describe('summary status', () => {
	it('records startedAt and an estimate from earlier runs, and saves the duration of a successful one', async () => {
		fs.writeFileSync(hooks.summaryHistoryFile, JSON.stringify([{ ms: 60000, size: 100 }, { ms: 120000, size: 100 }, { ms: 90000, size: 100 }]));
		const m = make();
		const dir = folder('a');
		let seen;
		m.summarize = async (f) => { seen = m.getSummaryStatus(f); return { ok: true, text: 'x' }; };
		await m.summarizeQueued(dir);
		assert.strictEqual(seen.phase, 'running');
		assert.ok(seen.startedAt > 0);
		assert.ok(seen.etaMs > 0);
		assert.strictEqual(history.load(hooks.summaryHistoryFile).length, 4);
	});

	it('cancel aborts the running request, skips the retry and clears the tray', async () => {
		const m = make();
		const dir = folder('a');
		let signal;
		m.summarize = (f, s) => { signal = s; return abortable(s); };
		const result = m.summarizeQueued(dir);
		await wait();
		assert.strictEqual(m.cancelSummary(dir), true);
		assert.deepStrictEqual(await result, { ok: false, cancelled: true, error: 'cancelled' });
		assert.strictEqual(signal.aborted, true);
		assert.strictEqual(m.getSummaryStatus(dir).phase, 'cancelled');
		await wait();
		assert.strictEqual(tray.at(-1), '');
		assert.strictEqual(m.cancelSummary(dir), false);
	});

	it('cancel drops a queued summary without running it, and an automatic one is not retried', async () => {
		const m = make();
		const [a, b] = [folder('a'), folder('b')];
		const ran = [];
		m.summarize = (f, s) => { ran.push(path.basename(f)); return abortable(s); };
		const first = m.summarizeQueued(a);
		const second = m.summarizeQueued(b);
		await wait();
		assert.strictEqual(m.getSummaryStatus(b).phase, 'queued');
		assert.strictEqual(m.cancelSummary(b), true);
		assert.match(tray.at(-1), /^Summarizing meeting\.\.\.$/);
		m.cancelSummary(a);
		await Promise.all([first, second]);
		assert.deepStrictEqual(ran, ['a']);
		assert.strictEqual(tray.at(-1), '');
	});
});

describe('summary progress', () => {
	const t0 = 1000000;
	it('shows elapsed alone with no history, then an estimate that never goes negative', () => {
		assert.strictEqual(progressText({ startedAt: t0 }, t0 + 72000), '1:12 elapsed');
		assert.strictEqual(progressText({ startedAt: t0, etaMs: 200000 }, t0 + 72000), '1:12 elapsed, about 3 min left');
		assert.strictEqual(progressText({ startedAt: t0, etaMs: 60000 }, t0 + 300000), '5:00 elapsed, a little longer');
		assert.strictEqual(progressText({}), '');
	});

	it('estimates from the median, scaled by transcript size when known, keeping the last 10', () => {
		const file = path.join(base, 'h.json');
		assert.strictEqual(history.estimate([], 5), null);
		assert.strictEqual(history.estimate([{ ms: 10 }, { ms: 30 }, { ms: 20 }], 0), 20);
		assert.strictEqual(history.estimate([{ ms: 100, size: 10 }, { ms: 300, size: 10 }, { ms: 200, size: 10 }], 20), 400);
		for (let i = 1; i <= 12; i++) history.record(file, { ms: i });
		assert.deepStrictEqual(history.load(file).map((e) => e.ms), [3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
	});
});

describe('summarizer abort', () => {
	it('passes the signal to the request and stops when it is aborted', async () => {
		const controller = new AbortController();
		let got;
		const fetchFn = async (url, init) => { got = init.signal; controller.abort(); init.signal.throwIfAborted(); };
		const meta = { title: 'T', transcript: [{ elapsed: '0:01', author: 'A', text: 'hi' }] };
		await assert.rejects(summarizeMeta(meta, { provider: 'openai', endpoint: 'http://127.0.0.1:1' }, { fetchFn, signal: controller.signal }));
		assert.strictEqual(got.aborted, true);
	});
});
