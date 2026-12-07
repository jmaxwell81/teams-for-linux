'use strict';

const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { RecorderSession } = require('../../app/plugins/recorder/session');

// A fresh module instance per test: the tool is a singleton with patched globals.
function load() {
	const id = require.resolve('../../app/plugins/recorder/renderer/audioRecorder');
	delete require.cache[id];
	return require(id);
}

class FakeTrack extends EventEmitter {
	constructor(kind = 'audio') { super(); this.kind = kind; this.readyState = 'live'; this.clones = []; this.stopped = false; }
	addEventListener(type, fn) { this.on(type, fn); }
	clone() { const c = new FakeTrack(this.kind); this.clones.push(c); return c; }
	stop() { this.stopped = true; }
}
class FakeStream { constructor(tracks = []) { this.tracks = tracks; } getAudioTracks() { return this.tracks; } }

function makeEnv() {
	const log = { sources: [], connected: [], recorders: [], ctxDestinationConnects: 0, closed: false };
	const dest = { stream: new FakeStream(), kind: 'dest' };
	class AudioContext {
		constructor() { this.destination = { kind: 'ctx-destination' }; }
		resume() { return Promise.resolve(); }
		createMediaStreamDestination() { return dest; }
		createMediaStreamSource(stream) {
			const node = {
				stream,
				connect: (to) => { log.connected.push(to); if (to === this.destination) log.ctxDestinationConnects++; },
				disconnect() { node.gone = true; },
			};
			log.sources.push(node);
			return node;
		}
		close() { log.closed = true; }
	}
	class MediaRecorder {
		static isTypeSupported(m) { return m === 'audio/webm;codecs=opus'; }
		constructor(stream, options) { this.stream = stream; this.options = options; this.state = 'inactive'; log.recorders.push(this); }
		start() { this.state = 'recording'; }
		stop() { this.state = 'inactive'; this.onstop?.(); }
	}
	class RTCPeerConnection {
		constructor() { this.listeners = {}; }
		addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
		emit(type, ev) { (this.listeners[type] ?? []).forEach((f) => f(ev)); }
	}
	const stream = new FakeStream([new FakeTrack()]);
	const calls = [];
	const navigator = { mediaDevices: { getUserMedia(c) { calls.push(c); return Promise.resolve(stream); } } };
	return { env: { AudioContext, MediaRecorder, RTCPeerConnection, MediaStream: FakeStream, Blob, navigator }, log, stream, calls, navigator, dest };
}

function makeIpc() {
	const handlers = {};
	const sent = [];
	return { on: (c, f) => { handlers[c] = f; }, send: (c, p) => sent.push([c, p]), handlers, sent };
}

describe('AudioRecorder', () => {
	let tool;
	afterEach(() => tool?.dispose());

	it('does nothing unless recorder.enabled and recorder.audio are both on', () => {
		tool = load();
		const { env, navigator } = makeEnv();
		const original = navigator.mediaDevices.getUserMedia;
		const ipc = makeIpc();
		tool.init({ recorder: { enabled: true, audio: false } }, ipc, env);
		tool.init({ recorder: { enabled: false, audio: true } }, ipc, env);
		assert.strictEqual(navigator.mediaDevices.getUserMedia, original);
		assert.deepStrictEqual(Object.keys(ipc.handlers), []);
	});

	it('passes getUserMedia constraints and the returned stream through untouched', async () => {
		tool = load();
		const { env, navigator, stream, calls } = makeEnv();
		tool.init({ recorder: { enabled: true, audio: true } }, makeIpc(), env);
		const constraints = { audio: { echoCancellation: false }, video: false };
		const got = await navigator.mediaDevices.getUserMedia(constraints);
		assert.strictEqual(got, stream);
		assert.strictEqual(calls[0], constraints);
		assert.deepStrictEqual(constraints, { audio: { echoCancellation: false }, video: false });
	});

	it('mixes clones of the local mic and remote tracks, never touching Teams\' tracks or the speakers', async () => {
		tool = load();
		const { env, navigator, stream, log, dest } = makeEnv();
		const ipc = makeIpc();
		tool.init({ recorder: { enabled: true, audio: true } }, ipc, env);
		await navigator.mediaDevices.getUserMedia({ audio: true });
		const pc = new env.RTCPeerConnection();
		const remote = new FakeTrack();
		pc.emit('track', { track: remote });
		pc.emit('track', { track: new FakeTrack('video') });

		ipc.handlers['plugin:recorder:command']({}, { action: 'start', audio: true, asrChunkSec: 0 });
		assert.strictEqual(log.sources.length, 2);
		assert.ok(log.connected.every((to) => to === dest), 'only the recording destination is connected');
		assert.strictEqual(log.ctxDestinationConnects, 0);
		assert.strictEqual(remote.clones.length, 1);
		assert.strictEqual(stream.tracks[0].clones.length, 1);
		assert.ok(!remote.stopped && !stream.tracks[0].stopped);

		ipc.handlers['plugin:recorder:command']({}, { action: 'stop' });
		assert.ok(log.closed);
		assert.ok(log.sources.every((s) => s.gone));
		assert.ok(!remote.stopped && !stream.tracks[0].stopped, 'stopping must not stop Teams\' tracks');
	});

	it('connects a remote track that arrives mid-recording and forwards chunks in order', async () => {
		tool = load();
		const { env, log } = makeEnv();
		const ipc = makeIpc();
		tool.init({ recorder: { enabled: true, audio: true } }, ipc, env);
		ipc.handlers['plugin:recorder:command']({}, { action: 'start', audio: true, asrChunkSec: 0 });
		const pc = new env.RTCPeerConnection();
		pc.emit('track', { track: new FakeTrack() });
		assert.strictEqual(log.sources.length, 1);

		const rec = log.recorders[0];
		assert.strictEqual(rec.options.mimeType, 'audio/webm;codecs=opus');
		for (const bytes of [[1], [2, 2]]) {
			await rec.ondataavailable({ data: new Blob([Uint8Array.from(bytes)]) });
		}
		const chunks = ipc.sent.filter(([c]) => c === 'plugin:recorder:audio-chunk').map(([, p]) => Array.from(p.data));
		assert.deepStrictEqual(chunks, [[1], [2, 2]]);
		assert.ok(ipc.sent.every(([, p]) => p.segment === 0));
	});

	it('runs a self-contained ASR recording per interval when asked', async () => {
		tool = load();
		const { env, log } = makeEnv();
		const ipc = makeIpc();
		tool.init({ recorder: { enabled: true, audio: true } }, ipc, env);
		ipc.handlers['plugin:recorder:command']({}, { action: 'start', audio: true, asrChunkSec: 30 });
		assert.strictEqual(log.recorders.length, 2);
		const asr = log.recorders[1];
		asr.ondataavailable({ data: new Blob([Uint8Array.from([9, 9, 9])]) });
		asr.stop();
		await new Promise((r) => setImmediate(r));
		const sent = ipc.sent.find(([c]) => c === 'plugin:recorder:asr-chunk');
		assert.deepStrictEqual(Array.from(sent[1].data), [9, 9, 9]);
		assert.ok(sent[1].endedAt >= sent[1].startedAt);
	});
});

describe('RecorderSession audio files', () => {
	it('appends audio incrementally, records when it started, and puts a resumed segment in its own file', () => {
		const base = fs.mkdtempSync(path.join(os.tmpdir(), 'recorder-audio-'));
		try {
			const start = 1_000_000;
			const s = new RecorderSession({ baseDir: base, startTime: start });
			s.appendAudio(Buffer.from('ab'), { segment: 0, startedAt: start + 2500 });
			s.appendAudio(Buffer.from('cd'), { segment: 0, startedAt: start + 9999 });
			s.appendAudio(Buffer.from('zz'), { segment: 1, startedAt: start + 60000 });
			assert.strictEqual(fs.readFileSync(path.join(s.dir, 'audio.webm'), 'utf8'), 'abcd');
			assert.strictEqual(fs.readFileSync(path.join(s.dir, 'audio-2.webm'), 'utf8'), 'zz');
			s.checkpoint();
			const meta = JSON.parse(fs.readFileSync(path.join(s.dir, 'meta.json'), 'utf8'));
			assert.deepStrictEqual([meta.hasAudio, meta.audioOffsetMs], [true, 2500]);
		} finally {
			fs.rmSync(base, { recursive: true, force: true });
		}
	});
});
