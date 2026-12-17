'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { normalizeRedact, createRedactor, redactModel, redactFileName, phoneOk, MAX_LINE } = require('../../app/plugins/recorder/redact');
const pack = require('../../app/plugins/recorder/meetingPack');

const ALL = { emails: true, phones: true, secrets: true, urls: true };
const run = (text, o = ALL) => {
	const rd = createRedactor(normalizeRedact(o));
	return { out: rd.text(text), stats: rd.stats() };
};

describe('redact: emails', () => {
	it('replaces addresses, including unicode ones, and counts them', () => {
		const { out, stats } = run('Mail ann.lee+x@example.co.uk or josé@exämple.de, not @handle or a@b.');
		assert.strictEqual(out, 'Mail [email] or [email], not @handle or a@b.');
		assert.strictEqual(stats.counts.email, 2);
		assert.match(stats.summary, /2 emails/);
	});
});

describe('redact: phones', () => {
	it('hides plausible numbers', () => {
		for (const p of ['+1 415 555 2671', '(415) 555-2671', '415-555-2671', '+14155552671', '+44 20 7946 0958', '415.555.2671']) assert.strictEqual(run(`call ${p} now`).out, 'call [phone] now', p);
	});
	it('leaves timestamps, dates, versions, ids, IPs and epoch values alone', () => {
		for (const t of ['at 10:30:15 on 2026-12-07', '[01:02:03]', 'v1.2.3.4567', '192.168.100.200', 'id 1700000000000', 'order 1234567890', 'pi 3.14159265358979', '12 34 56', '2026-12-07 10:00', 'port 8080 and 9090']) assert.strictEqual(run(t).out, t, t);
	});
	it('phoneOk needs 10 to 15 digits', () => {
		assert.ok(!phoneOk('555-1234'));
		assert.ok(phoneOk('555-123-4567'));
		assert.ok(!phoneOk('1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6'));
	});
});

describe('redact: secrets', () => {
	const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk';
	const cases = {
		aws: 'AKIAIOSFODNN7EXAMPLE',
		github: `ghp_${'a1B2c3D4e5'.repeat(4)}`,
		openai: 'sk-proj-abcdefghijklmnop1234567890',
		anthropic: 'sk-ant-api03-abcdefghijklmnopqrstu',
		slack: 'xoxb-1234567890-abcdefghij',
		jwt,
		bearer: 'Bearer abcdef123456.token-value',
		hex: 'a3f5c9d1e7b24680a3f5c9d1e7b24680',
		b64: 'dGhpcyBpcyBhIHNlY3JldCB0b2tlbiB2YWx1ZSAxMjM0NTY3',
	};
	for (const [name, secret] of Object.entries(cases)) {
		it(`hides ${name}`, () => {
			const { out, stats } = run(`here: ${secret} done`);
			assert.ok(!out.includes(secret.slice(4, 20)), out);
			assert.ok(out.includes('[secret]'));
			assert.strictEqual(stats.counts.secret, 1, out);
		});
	}
	it('keeps the label and hides the value of password-style text', () => {
		assert.strictEqual(run('password: hunter22').out, 'password: [secret]');
		assert.strictEqual(run('API_KEY="abc12345"').out, 'API_KEY="[secret]"');
		assert.strictEqual(run('the password is swordfish!').out, 'the password is [secret]');
		assert.strictEqual(run('token: true, secret = null').out, 'token: true, secret = null');
	});
	it('hides a whole private key block, or everything after a cut-off BEGIN line', () => {
		const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\nabc\n-----END RSA PRIVATE KEY-----';
		const { out, stats } = run(`before\n${pem}\nafter`);
		assert.strictEqual(out, 'before\n[secret]\nafter');
		assert.strictEqual(stats.counts.secret, 1);
		assert.strictEqual(run('x\n-----BEGIN PRIVATE KEY-----\nMIIE\nmore').out, 'x\n[secret]');
	});
	it('does not touch ordinary long words, paths, plain numbers or uuids', () => {
		for (const t of ['internationalization-and-localization-considerations', '/usr/local/share/applications/some/deep/path', '0123456789012345678901234567890123456789', '123e4567-e89b-12d3-a456-426614174000', 'The token expires tomorrow']) assert.strictEqual(run(t).out, t, t);
	});
	it('is idempotent: tokens are not hidden again', () => {
		const once = run('password: hunter22 and AKIAIOSFODNN7EXAMPLE').out;
		assert.strictEqual(run(once).out, once);
	});
});

describe('redact: link queries', () => {
	it('cuts the query and token fragments, keeps host and path', () => {
		assert.strictEqual(run('see https://x.example/a/b?id=1&t=zz and https://y.example/p#access_token=abc.', { urls: true }).out, 'see https://x.example/a/b?[query] and https://y.example/p#[query].');
		assert.strictEqual(run('plain https://x.example/a#section ok', { urls: true }).out, 'plain https://x.example/a#section ok');
	});
});

describe('redact: names', () => {
	it('matches whole words, any case, unicode, multi-word names; not parts of other words', () => {
		const rd = createRedactor(normalizeRedact({ names: ['Ann', 'Dana  Smith', 'Zoë', 'Atlas'] }));
		assert.strictEqual(rd.text('ann met DANA smith and zoë about Atlas. Annie, Joanna and Zoë\'s plan'), '[name] met [name] and [name] about [name]. Annie, Joanna and [name]\'s plan');
		assert.strictEqual(rd.stats().counts.name, 5);
	});
	it('escapes regex characters and merges the configured list', () => {
		const o = normalizeRedact({ names: ['a.b', '(x+)+y'] }, ['Config Name']);
		assert.deepStrictEqual(o.names, ['a.b', '(x+)+y', 'Config Name']);
		const rd = createRedactor(o);
		assert.strictEqual(rd.text('a.b axb (x+)+y Config Name'), '[name] axb [name] [name]');
	});
	it('does not rewrite an existing token', () => {
		assert.strictEqual(createRedactor(normalizeRedact({ names: ['email'] })).text('[email] is email'), '[email] is [name]');
	});
});

describe('redact: options', () => {
	it('returns null when nothing is on, and only literal true switches a kind on', () => {
		assert.strictEqual(normalizeRedact({}), null);
		assert.strictEqual(normalizeRedact({ emails: 'yes', phones: 1 }), null);
		assert.deepStrictEqual(normalizeRedact({ emails: true }).emails, true);
	});
	it('bounds the name list and name length, and ignores non-strings', () => {
		const names = Array.from({ length: 500 }, (_, i) => `name${i}`).concat([42, null, 'a', 'x'.repeat(500)]);
		const o = normalizeRedact({ names });
		assert.strictEqual(o.names.length, 200);
		assert.ok(o.names.every((n) => n.length <= 80));
	});
});

describe('redact: samples and counts', () => {
	it('masks samples, lists at most 8 and counts every match', () => {
		const text = Array.from({ length: 20 }, (_, i) => `user${i}@example.com`).join(' ');
		const { stats } = run(text);
		assert.strictEqual(stats.counts.email, 20);
		assert.strictEqual(stats.samples.length, 8);
		assert.ok(stats.samples.every((s) => s.text.includes('*') && !s.text.includes('example')));
		assert.strictEqual(run('nothing here').stats.summary, 'Nothing found');
	});
	it('summarises like "12 emails, 3 secrets, 4 names"', () => {
		const rd = createRedactor(normalizeRedact({ emails: true, secrets: true, names: ['Ann'] }));
		rd.text('a@b.com c@d.com password: abcd Ann Ann');
		assert.strictEqual(rd.stats().summary, '2 emails, 1 secret, 2 names');
	});
});

describe('redact: hostile input', () => {
	const time = (fn) => {
		const t = process.hrtime.bigint();
		fn();
		return Number(process.hrtime.bigint() - t) / 1e6;
	};
	const rd = () => createRedactor(normalizeRedact({ ...ALL, names: ['Ann', 'Dana Smith'] }));
	for (const [name, make] of [
		['one huge line of word characters', () => 'a'.repeat(1_000_000)],
		['digits and separators', () => '1-'.repeat(500_000)],
		['many at signs', () => 'a@'.repeat(300_000)],
		['dots and labels', () => 'x.'.repeat(500_000)],
		['near-miss emails', () => `${'a'.repeat(60)}@${'b'.repeat(60)}.`.repeat(5000)],
		['bearer words', () => 'Bearer '.repeat(100_000)],
		['password labels', () => 'password: '.repeat(60_000)],
		['unterminated key', () => `-----BEGIN PRIVATE KEY-----${'A'.repeat(1_000_000)}`],
		['spaces', () => ' '.repeat(1_000_000)],
		['names', () => 'Dana '.repeat(200_000)],
		['jwt-like', () => `eyJ${'a'.repeat(100_000)}.${'b'.repeat(100_000)}`],
	]) {
		it(`stays fast on ${name}`, () => {
			const input = make();
			const ms = time(() => rd().text(input));
			assert.ok(ms < 2500, `${name} took ${ms.toFixed(0)} ms`);
		});
	}
	it('cuts very long lines into bounded pieces and still finds matches in each', () => {
		const line = `${'word '.repeat(MAX_LINE)}ann@example.com`;
		assert.ok(rd().text(line).endsWith('[email]'));
	});
	it('never lets a secret through at a piece boundary', () => {
		const out = rd().text(`${'x'.repeat(MAX_LINE - 10)} ${'ghp_'}${'A1b2C3d4E5'.repeat(4)}`);
		assert.ok(!out.includes('A1b2C3d4E5'));
	});
});

describe('redact: the pack', () => {
	const meta = {
		title: 'Call with ann@example.com',
		recordedAt: '2026-12-07T10:00:00.000Z',
		duration: 600000,
		transcript: [
			{ elapsed: '00:01', timestamp: 1000, author: 'Ann', text: 'My number is +1 415 555 2671, token: abcd1234efgh' },
			{ elapsed: '00:09', timestamp: 9000, author: 'Screenshot', text: 'caption with Ann', source: 'shot', ocr: 'secret OCR text', images: [{ file: 'manual-0001.png' }] },
		],
	};
	const files = { 'meta.json': JSON.stringify(meta), 'summary.md': '# Summary\n- Ann: email bob@example.org https://x.example/p?t=1\n', 'notes.md': '# Notes\nNotes for Ann\n' };
	const io = { read: (r) => (r in files ? files[r] : null), imagePath: (r) => (r === 'manual-0001.png' ? '/rec/manual-0001.png' : null) };
	const base = { summary: true, notes: true, transcript: true, fromMs: null, toMs: null, images: ['manual-0001.png'], format: 'markdown' };

	it('normalizeOptions carries redact and leaving images out clears them', () => {
		const m = { shots: [], transcript: meta.transcript };
		const r = pack.normalizeOptions({ ...base, redact: { emails: true, noImages: true, names: ['Ann'] } }, m, 'both', ['Bob']);
		assert.ok(r.ok);
		assert.deepStrictEqual(r.options.images, []);
		assert.deepStrictEqual(r.options.redact.names, ['Ann', 'Bob']);
		assert.strictEqual(pack.normalizeOptions({ ...base, redact: {} }, m).options.redact, null);
	});

	it('redacts every text field of the model and drops OCR-derived captions on request', () => {
		const built = pack.buildModel({ io, options: { ...base, redact: null } });
		const rd = createRedactor(normalizeRedact({ ...ALL, names: ['Ann'], captions: true }));
		const model = redactModel(built.model, rd);
		const all = JSON.stringify(model);
		for (const leak of ['ann@example.com', '415 555', 'abcd1234efgh', 'bob@example.org', 't=1', 'Ann']) assert.ok(!all.includes(leak), leak);
		assert.strictEqual(model.images[0].caption, '');
		assert.ok(!all.includes('OCR'));
		assert.match(model.transcript[0].text, /\[phone\].*token: \[secret\]/);
	});

	it('preview counts without writing, and the pack and PDF name are redacted while the recording is untouched', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redact-pack-'));
		try {
			const folder = path.join(dir, 'Call with ann@example.com');
			fs.mkdirSync(folder);
			for (const [k, v] of Object.entries(files)) fs.writeFileSync(path.join(folder, k), v);
			const options = { ...base, images: [], redact: normalizeRedact({ ...ALL, names: ['Ann'] }) };
			const pv = pack.previewRedaction({ folder, options });
			assert.ok(pv.ok);
			assert.ok(pv.counts.email >= 3 && pv.counts.name >= 3 && pv.counts.phone === 1 && pv.counts.secret === 1 && pv.counts.url === 1, JSON.stringify(pv.counts));
			assert.ok(!fs.existsSync(path.join(folder, 'Call with ann@example.com - pack')));
			const done = await pack.createPack({ folder, options: { ...options, format: 'both' }, pdf: async () => Buffer.from('%PDF') });
			assert.ok(done.ok, done.error);
			const md = fs.readFileSync(path.join(done.packDir, 'pack.md'), 'utf8');
			assert.ok(!/ann@example|415 555|abcd1234|bob@example|Ann/.test(md), md);
			assert.ok(md.includes('\\[email\\]') && md.includes('\\[name\\]'), md);
			assert.deepStrictEqual(fs.readdirSync(done.packDir).sort(), [`${redactFileName(createRedactor(options.redact), 'Call with ann@example.com')}.pdf`, 'pack.md'].sort());
			assert.ok(!fs.readdirSync(done.packDir).some((f) => /ann|@/.test(f)));
			assert.strictEqual(fs.readFileSync(path.join(folder, 'summary.md'), 'utf8'), files['summary.md']);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
