'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { summarizeMeta, summarizeFolder, resolveConfig, chunkByChars, stripThink, buildSummaryPrompt } = require('../../app/plugins/recorder/summarizer');

const meta = (n = 3) => ({
	title: 'Weekly Sync', recordedAt: '2026-12-01T10:00:00Z', participants: ['Ann', 'Bob'],
	transcript: Array.from({ length: n }, (_, i) => ({ elapsed: `00:0${i}`, timestamp: i * 1000, author: i % 2 ? 'Bob' : 'Ann', text: `line number ${i}` })),
});

const ollama = (reply, calls) => async (url, init) => {
	calls.push({ url, body: JSON.parse(init.body), method: init.method });
	return { ok: true, status: 200, json: async () => ({ response: typeof reply === 'function' ? reply(calls.length) : reply }) };
};

describe('resolveConfig', () => {
	it('defaults per provider and rejects non-http endpoints', () => {
		assert.deepStrictEqual(resolveConfig({}), { provider: 'ollama', base: 'http://localhost:11434', model: 'llama3' });
		assert.strictEqual(resolveConfig({ provider: 'openai' }).base, 'http://localhost:8082');
		assert.strictEqual(resolveConfig({ endpoint: 'file:///x' }), null);
		assert.strictEqual(resolveConfig({ endpoint: 'nope' }), null);
		assert.strictEqual(resolveConfig({ provider: 'openai', endpoint: 'http://h:1/' }).base, 'http://h:1');
	});
});

describe('summarizeMeta', () => {
	it('sends one Ollama request with owner and due-date instructions for a short transcript', async () => {
		const calls = [];
		const out = await summarizeMeta(meta(), {}, { fetchFn: ollama('## Summary\n- ok', calls) });
		assert.strictEqual(out, '## Summary\n- ok');
		assert.strictEqual(calls.length, 1);
		assert.strictEqual(calls[0].url, 'http://localhost:11434/api/generate');
		assert.strictEqual(calls[0].method, 'POST');
		assert.strictEqual(calls[0].body.stream, false);
		assert.match(calls[0].body.prompt, /\[Ann\]|Action Items/);
		assert.match(calls[0].body.prompt, /due:/);
		assert.match(calls[0].body.prompt, /\[00:01\] Bob: line number 1/);
	});

	it('speaks the OpenAI chat format to an OpenAI-compatible server', async () => {
		const seen = [];
		const fetchFn = async (url, init) => { seen.push([url, JSON.parse(init.body)]); return { ok: true, json: async () => ({ choices: [{ message: { content: ' done ' } }] }) }; };
		const out = await summarizeMeta(meta(), { provider: 'openai' }, { fetchFn });
		assert.strictEqual(out, 'done');
		assert.strictEqual(seen[0][0], 'http://localhost:8082/v1/chat/completions');
		assert.strictEqual(seen[0][1].messages[0].role, 'user');
	});

	it('maps long transcripts in chunks then reduces them in one final call', async () => {
		const calls = [];
		const out = await summarizeMeta(meta(40), {}, { fetchFn: ollama((n) => `reply ${n}`, calls), chunkChars: 200 });
		assert.ok(calls.length >= 3);
		assert.match(calls.at(-1).body.prompt, /NOTES FROM ALL PARTS/);
		assert.match(calls.at(-1).body.prompt, /reply 1/);
		assert.strictEqual(out, `reply ${calls.length}`);
	});

	it('rejects an empty transcript and a bad endpoint', async () => {
		await assert.rejects(summarizeMeta({ transcript: [] }, {}), /empty/);
		await assert.rejects(summarizeMeta(meta(), { endpoint: 'ftp://x' }), /valid http/);
	});
});

describe('helpers', () => {
	it('chunkByChars never drops content and respects the limit', () => {
		const lines = ['a'.repeat(50), 'b'.repeat(50), 'c'.repeat(500)];
		const chunks = chunkByChars(lines, 120);
		assert.ok(chunks.every((c) => c.length <= 120));
		assert.strictEqual(chunks.join('').replaceAll('\n', '').length, 600);
	});

	it('stripThink removes reasoning blocks', () => {
		assert.strictEqual(stripThink('<think>hmm\nmore</think>\nAnswer'), 'Answer');
	});

	it('prompt names the meeting and participants', () => {
		const p = buildSummaryPrompt(meta(), 'body');
		assert.match(p, /MEETING: Weekly Sync/);
		assert.match(p, /PARTICIPANTS: Ann, Bob/);
	});
});

describe('summarizeFolder', () => {
	let dir;
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recorder-summary-'));
		fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta()));
		fs.writeFileSync(path.join(dir, 'transcript.md'), 'TRANSCRIPT');
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	it('writes summary.md beside the transcript and records it in meta.json', async () => {
		const res = await summarizeFolder(dir, {}, { fetchFn: ollama('## Action Items\n- Ann: send notes (due: Friday)', []) });
		assert.strictEqual(res.ok, true);
		const md = fs.readFileSync(path.join(dir, 'summary.md'), 'utf8');
		assert.match(md, /^# Weekly Sync/);
		assert.match(md, /Ann: send notes \(due: Friday\)/);
		assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')).summary, 'summary.md');
	});

	it('never throws and leaves the saved transcript untouched when the server fails', async () => {
		const warn = console.warn;
		console.warn = () => {};
		try {
			const down = async () => { throw new Error('ECONNREFUSED'); };
			const res = await summarizeFolder(dir, {}, { fetchFn: down });
			assert.deepStrictEqual(res, { ok: false, error: 'ECONNREFUSED' });
			assert.ok(!fs.existsSync(path.join(dir, 'summary.md')));
			assert.strictEqual(fs.readFileSync(path.join(dir, 'transcript.md'), 'utf8'), 'TRANSCRIPT');
			const bad = await summarizeFolder(path.join(dir, 'missing'), {});
			assert.strictEqual(bad.ok, false);
			const http = await summarizeFolder(dir, {}, { fetchFn: async () => ({ ok: false, status: 500 }) });
			assert.match(http.error, /500/);
		} finally {
			console.warn = warn;
		}
	});
});
