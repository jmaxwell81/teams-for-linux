'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const { normalizeEndpoint, transcribeChunk, parseTranscription, windowHasCaptions, segmentsToEntries, TranscriptionQueue } =
	require('../../app/plugins/recorder/transcriber');
const { RecorderSession } = require('../../app/plugins/recorder/session');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const okJson = (body) => async () => ({ ok: true, status: 200, json: async () => body });

describe('normalizeEndpoint', () => {
	it('accepts a base URL or the full path, http(s) only', () => {
		assert.strictEqual(normalizeEndpoint('http://localhost:8080'), 'http://localhost:8080/v1/audio/transcriptions');
		assert.strictEqual(normalizeEndpoint('http://localhost:8080/'), 'http://localhost:8080/v1/audio/transcriptions');
		assert.strictEqual(normalizeEndpoint('http://h/v1/audio/transcriptions'), 'http://h/v1/audio/transcriptions');
		assert.strictEqual(normalizeEndpoint('file:///etc/passwd'), null);
		assert.strictEqual(normalizeEndpoint('nonsense'), null);
		assert.strictEqual(normalizeEndpoint(''), null);
		assert.strictEqual(normalizeEndpoint(undefined), null);
	});
});

describe('parseTranscription / segmentsToEntries', () => {
	it('reads verbose_json segments and falls back to plain text', () => {
		assert.deepStrictEqual(parseTranscription({ segments: [{ start: 1.5, end: 3, text: ' Hello ' }, { start: 4, end: 5, text: ' ' }] }),
			[{ start: 1.5, end: 3, text: 'Hello' }]);
		assert.deepStrictEqual(parseTranscription({ text: ' Hi there ' }), [{ start: 0, end: 0, text: 'Hi there' }]);
		assert.deepStrictEqual(parseTranscription({}), []);
		assert.deepStrictEqual(parseTranscription(null), []);
	});

	it('offsets segment times by the chunk start and marks the rows source=asr', () => {
		const rows = segmentsToEntries([{ start: 2, end: 3, text: 'Hello' }], 60000);
		assert.deepStrictEqual(rows, [{ elapsed: '01:02', timestamp: 62000, author: 'Speaker', text: 'Hello', source: 'asr' }]);
	});
});

describe('windowHasCaptions', () => {
	it('is true only when a caption or chat row falls in the window', () => {
		const t = [{ timestamp: 40000, text: 'x' }, { timestamp: 200000, text: 'y', source: 'asr' }];
		assert.ok(windowHasCaptions(t, 30000, 60000));
		assert.ok(!windowHasCaptions(t, 100000, 130000));
		assert.ok(!windowHasCaptions([{ timestamp: 120000, text: 'x', source: 'asr' }], 100000, 130000), 'asr rows do not count');
		assert.ok(!windowHasCaptions([], 0, 30000));
	});
});

describe('transcribeChunk', () => {
	it('posts multipart form data and returns segments', async () => {
		let seen;
		const fetchFn = async (url, init) => { seen = { url, init }; return { ok: true, json: async () => ({ segments: [{ start: 0, end: 1, text: 'ok' }] }) }; };
		const out = await transcribeChunk(Uint8Array.from([1, 2]), { endpoint: 'http://h/v1/audio/transcriptions', model: 'm', language: 'en', fetchFn });
		assert.deepStrictEqual(out, [{ start: 0, end: 1, text: 'ok' }]);
		assert.strictEqual(seen.init.method, 'POST');
		assert.ok(seen.init.body instanceof FormData);
		assert.strictEqual(seen.init.body.get('model'), 'm');
		assert.strictEqual(seen.init.body.get('language'), 'en');
		assert.strictEqual(seen.init.body.get('response_format'), 'verbose_json');
	});

	it('throws on a non-2xx reply', async () => {
		await assert.rejects(transcribeChunk(Uint8Array.from([1]), { endpoint: 'http://h', fetchFn: async () => ({ ok: false, status: 503 }) }), /503/);
	});
});

describe('TranscriptionQueue', () => {
	it('transcribes in order, skips windows already covered by captions, and delivers entries', async () => {
		const got = [];
		const q = new TranscriptionQueue({
			endpoint: 'http://h', onEntries: (e) => got.push(...e),
			skip: (s) => s === 30000, fetchFn: okJson({ segments: [{ start: 1, end: 2, text: 'words' }] }),
		});
		q.push(Uint8Array.from([1]), 0, 30000);
		q.push(Uint8Array.from([1]), 30000, 60000);
		q.push(Uint8Array.from([1]), 60000, 90000);
		await q.idle();
		assert.deepStrictEqual(got.map((e) => e.timestamp), [1000, 61000]);
	});

	it('warns once per outage, keeps going and recovers silently', async () => {
		const warnings = [];
		const orig = console.warn;
		console.warn = (...a) => warnings.push(a.join(' '));
		try {
			let up = false;
			const got = [];
			const q = new TranscriptionQueue({
				endpoint: 'http://h', onEntries: (e) => got.push(...e), skip: () => false,
				fetchFn: async () => { if (!up) throw new Error('ECONNREFUSED'); return { ok: true, json: async () => ({ text: 'back' }) }; },
			});
			q.push(Uint8Array.from([1]), 0, 1); q.push(Uint8Array.from([1]), 1, 2);
			await q.idle();
			assert.strictEqual(warnings.length, 1);
			up = true;
			q.push(Uint8Array.from([1]), 2, 3);
			await q.idle();
			assert.strictEqual(got.length, 1);
			assert.strictEqual(warnings.length, 1);
		} finally {
			console.warn = orig;
		}
	});

	it('drops chunks beyond the queue cap instead of growing without bound', () => {
		const q = new TranscriptionQueue({ endpoint: 'http://h', onEntries() {}, skip: () => false, fetchFn: () => new Promise(() => {}) });
		const results = Array.from({ length: 14 }, (_, i) => q.push(Uint8Array.from([1]), i, i + 1));
		assert.ok(results.includes(false));
	});
});

describe('RecorderSession with speech-to-text rows', () => {
	it('keeps asr rows apart from renderer indices and merges them in time order on disk', () => {
		const base = fs.mkdtempSync(path.join(os.tmpdir(), 'recorder-asr-'));
		try {
			const s = new RecorderSession({ baseDir: base });
			s.apply({ op: 'add', index: 0, entry: { elapsed: '00:50', timestamp: 50000, author: 'Ann', text: 'caption line' } });
			s.addAsr([{ elapsed: '00:10', timestamp: 10000, author: 'Speaker', text: 'spoken early', source: 'asr' }]);
			assert.strictEqual(s.transcript.length, 1);
			assert.ok(s.apply({ op: 'update', index: 0, entry: { elapsed: '00:50', timestamp: 50000, author: 'Ann', text: 'caption line more' } }));
			s.finalize();
			const meta = JSON.parse(fs.readFileSync(path.join(s.dir, 'meta.json'), 'utf8'));
			assert.deepStrictEqual(meta.transcript.map((e) => e.text), ['spoken early', 'caption line more']);
			assert.strictEqual(meta.hasAsr, true);
			assert.match(fs.readFileSync(path.join(s.dir, 'transcript.md'), 'utf8'), /🎙 \*\*Speaker:\*\* spoken early/);
		} finally {
			fs.rmSync(base, { recursive: true, force: true });
		}
	});
});
