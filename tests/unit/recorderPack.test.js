'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const pack = require('../../app/plugins/recorder/meetingPack');
const busEvents = require('../../app/plugins/recorder/busEvents');
const { fragment } = (() => {
	try {
		return { fragment: require('../../app/plugins/recorder/configFragment') };
	} catch {
		return {};
	}
})();

const HOSTILE = '<script>alert(1)</script> [x](javascript:alert(1)) | a | b';
const meta = (extra = {}) => ({
	title: 'Weekly <b>sync</b>',
	recordedAt: '2026-12-07T10:00:00.000Z',
	duration: 3600000,
	shots: [{ file: 'screenshot-0001.jpg', timestamp: 5000 }, { file: 'screenshot-0002.jpg', timestamp: 65000 }],
	transcript: [
		{ elapsed: '00:01', timestamp: 1000, author: 'Ann', text: 'Hello team' },
		{ elapsed: '01:00', timestamp: 60000, author: '**[Mallory]**', text: HOSTILE },
		{ elapsed: '02:00', timestamp: 120000, author: 'Bob', text: '# not a heading' },
		{ elapsed: '02:10', timestamp: 130000, author: 'Screenshot', text: 'a caption', source: 'shot', images: [{ file: 'manual-0001.png', alt: 'Screenshot' }] },
	],
	...extra,
});
const io = (files, images = ['manual-0001.png', 'screenshot-0001.jpg', 'screenshot-0002.jpg']) => ({
	read: (rel) => (rel in files ? files[rel] : null),
	imagePath: (rel) => (images.includes(rel) ? `/rec/${rel}` : null),
});
const opts = (o = {}) => ({ summary: true, notes: true, transcript: true, fromMs: null, toMs: null, images: [], format: 'both', ...o });
const SUMMARY = '# Summary\nWe agreed.\n\n## Action Items\n- Ann: send the deck (due: Friday)\n- Bob: book a room\n';

describe('image names', () => {
	it('accepts the recorder file names and archived chat images only', () => {
		for (const ok of ['manual-0001.png', 'screenshot-0012.jpg', 'screenshot-10000.webp', 'images/0123456789-1.png']) assert.ok(pack.isPackImage(ok), ok);
		for (const bad of ['../manual-0001.png', 'images/../../etc/passwd', '/etc/passwd', 'manual-0001.png/../x.png', 'manual-1.png', 'manual-0001.svg', 'images/abc-1.png', 'images/0123456789-1.png\n', '', null, 42, 'a'.repeat(100)]) assert.ok(!pack.isPackImage(bad), String(bad));
	});

	it('lists images oldest first: manual ones are kind manual, timed ones interval, no duplicates', () => {
		const list = pack.listPackImages(meta());
		assert.deepStrictEqual(list.map((i) => [i.file, i.kind]), [['screenshot-0001.jpg', 'interval'], ['screenshot-0002.jpg', 'interval'], ['manual-0001.png', 'manual']].sort((a, b) => list.findIndex((i) => i.file === a[0]) - list.findIndex((i) => i.file === b[0])));
		assert.strictEqual(list.length, 3);
		assert.strictEqual(list.find((i) => i.file === 'manual-0001.png').kind, 'manual');
		assert.strictEqual(list[0].file, 'screenshot-0001.jpg');
	});

	it('ignores image names meta.json holds that fail the pattern', () => {
		const m = meta({ shots: [{ file: '../../secret.png', timestamp: 1 }], transcript: [{ timestamp: 1, text: 'x', images: [{ file: '/etc/passwd' }] }] });
		assert.deepStrictEqual(pack.listPackImages(m), []);
	});
});

describe('normalizeOptions', () => {
	const m = meta();
	it('accepts a good request and drops duplicates', () => {
		const r = pack.normalizeOptions({ summary: true, notes: false, transcript: true, fromMs: 1000, toMs: 5000, images: ['manual-0001.png', 'manual-0001.png'], format: 'pdf' }, m);
		assert.ok(r.ok);
		assert.deepStrictEqual(r.options, { summary: true, notes: false, transcript: true, fromMs: 1000, toMs: 5000, images: ['manual-0001.png'], format: 'pdf', redact: null });
	});
	it('refuses traversal names, unknown images and too many images', () => {
		for (const name of ['../manual-0001.png', 'images/../../x.png', '/etc/passwd']) assert.strictEqual(pack.normalizeOptions({ images: [name] }, m).ok, false, name);
		assert.strictEqual(pack.normalizeOptions({ images: ['manual-0099.png'] }, m).ok, false);
		assert.strictEqual(pack.normalizeOptions({ images: Array(201).fill('manual-0001.png') }, m).ok, false);
		assert.strictEqual(pack.normalizeOptions({ images: 'manual-0001.png' }, m).ok, true); // not an array: no images
	});
	it('bounds the time range', () => {
		for (const bad of [{ fromMs: -1 }, { fromMs: 1.5 }, { toMs: '5' }, { toMs: 1e12 }, { fromMs: 9, toMs: 3 }, { fromMs: NaN }]) assert.strictEqual(pack.normalizeOptions(bad, m).ok, false, JSON.stringify(bad));
		assert.strictEqual(pack.normalizeOptions({ fromMs: 3, toMs: 3 }, m).ok, true);
	});
	it('only a literal true turns a part on, and the format falls back to the configured default', () => {
		const r = pack.normalizeOptions({ summary: 'yes', notes: 1, format: 'docx' }, m, 'markdown');
		assert.deepStrictEqual([r.options.summary, r.options.notes, r.options.transcript, r.options.format], [false, false, false, 'markdown']);
		assert.strictEqual(pack.normalizeOptions({}, m, 'nonsense').options.format, 'both');
	});
});

describe('sliceTranscript', () => {
	const rows = meta().transcript;
	it('keeps rows inside the range, both ends included', () => {
		assert.deepStrictEqual(pack.sliceTranscript(rows, 60000, 120000).map((r) => r.timestamp), [60000, 120000]);
		assert.deepStrictEqual(pack.sliceTranscript(rows, 125000, null).map((r) => r.timestamp), [130000]);
		assert.deepStrictEqual(pack.sliceTranscript(rows, null, 1000).map((r) => r.timestamp), [1000]);
	});
	it('returns everything with no range, nothing for an empty one, and drops rows without a time only when a range is set', () => {
		assert.strictEqual(pack.sliceTranscript(rows).length, 4);
		assert.deepStrictEqual(pack.sliceTranscript(rows, 500000, 600000), []);
		assert.strictEqual(pack.sliceTranscript([{ text: 'x' }]).length, 1);
		assert.strictEqual(pack.sliceTranscript([{ text: 'x' }], 0, 10).length, 0);
		assert.deepStrictEqual(pack.sliceTranscript(undefined, 0, 1), []);
	});
});

describe('buildModel', () => {
	const files = { 'meta.json': JSON.stringify(meta()), 'summary.md': SUMMARY, 'notes.md': '# Notes\n\nremember the milk' };
	const now = () => Date.UTC(2026, 11, 8);
	it('collects the chosen parts, skipping rows that are only images and the notes heading', () => {
		const r = pack.buildModel({ io: io(files), options: opts({ images: ['manual-0001.png'] }), now });
		assert.ok(r.ok);
		assert.strictEqual(r.model.notes, 'remember the milk');
		assert.strictEqual(r.model.transcript.length, 3);
		assert.strictEqual(r.model.images.length, 1);
		assert.strictEqual(r.model.createdAt, '2026-12-08T00:00:00.000Z');
	});
	it('applies the time range to the transcript only', () => {
		const r = pack.buildModel({ io: io(files), options: opts({ fromMs: 60000, toMs: 60000, summary: false, notes: false }), now });
		assert.deepStrictEqual(r.model.transcript.map((t) => t.elapsed), ['01:00']);
		assert.deepStrictEqual(r.model.range, { fromMs: 60000, toMs: 60000 });
	});
	it('skips a part the recording does not have, and an image file that is gone', () => {
		const r = pack.buildModel({ io: io({ 'meta.json': files['meta.json'] }, []), options: opts({ images: ['manual-0001.png'] }), now });
		assert.ok(r.ok);
		assert.strictEqual(r.model.summary, '');
		assert.strictEqual(r.model.images.length, 0);
	});
	it('refuses an empty pack and an unreadable recording', () => {
		const empty = pack.buildModel({ io: io({ 'meta.json': JSON.stringify(meta({ transcript: [] })) }), options: opts(), now });
		assert.strictEqual(empty.ok, false);
		assert.match(empty.error, /nothing/i);
		assert.strictEqual(pack.buildModel({ io: io({}), options: opts(), now }).ok, false);
		assert.strictEqual(pack.buildModel({ io: io({ 'meta.json': '{' }), options: opts(), now }).ok, false);
		assert.strictEqual(pack.buildModel({ io: io(files), options: opts({ summary: false, notes: false, transcript: false }), now }).ok, false);
	});
});

describe('markdown builder', () => {
	const model = () => pack.buildModel({ io: io({ 'meta.json': JSON.stringify(meta()), 'summary.md': SUMMARY }), options: opts({ notes: false, images: ['manual-0001.png', 'screenshot-0001.jpg'] }), now: () => 0 }).model;

	it('has the sections and relative image links', () => {
		const md = pack.buildPackMarkdown(model());
		for (const s of ['## Summary', '## Transcript', '## Screenshots', '- Ann: send the deck']) assert.ok(md.includes(s), s);
		assert.ok(md.includes('](images/manual-0001.png)'));
		assert.ok(md.includes('](images/screenshot-0001.jpg)'));
		assert.ok(!md.includes('## Notes'));
	});
	it('escapes hostile titles, authors and transcript text', () => {
		const md = pack.buildPackMarkdown(model());
		assert.ok(!md.includes('<script>'));
		assert.ok(!md.includes('<b>'));
		assert.ok(md.includes('&lt;script&gt;'));
		assert.ok(!/(^|[^\\])\]\(javascript:/.test(md), 'no live javascript link');
		assert.ok(md.includes('\\]\\(javascript:') || md.includes('\\](javascript:'));
		assert.ok(md.includes('\\|'));
		assert.ok(md.includes('\\# not a heading'));
		assert.ok(md.includes('**\\*\\*\\[Mallory\\]\\*\\*:**'));
	});
	it('mdText neutralizes a line that would start a block', () => {
		assert.strictEqual(pack.mdText('**[x]** hi'), '\\*\\*\\[x\\]\\*\\* hi');
		assert.strictEqual(pack.mdText('# h'), '\\# h');
		assert.strictEqual(pack.mdText('- item'), '\\- item');
		assert.strictEqual(pack.mdText('1. item'), '\\1. item');
		assert.strictEqual(pack.mdText('> quote'), '&gt; quote');
		assert.strictEqual(pack.mdText('a\n\nb\tc'), 'a b c');
	});
	it('removes raw HTML, unsafe links and reference definitions from the summary', () => {
		const m = model();
		m.transcript = [];
		m.summary = '<img src=x onerror=1>\n[ok](https://example.com) [bad](javascript:alert(1)) ![p](file:///etc/passwd) [e](jav&#x61;script:1)\n[ref]: javascript:alert(1)\n[m](mailto:a@b.c) [h](#top)';
		const md = pack.buildPackMarkdown(m);
		assert.ok(!md.includes('<img'));
		assert.ok(md.includes('[ok](https://example.com)'));
		assert.ok(md.includes('[m](mailto:a@b.c)') && md.includes('[h](#top)'));
		assert.ok(!/javascript:/.test(md) && !md.includes('file:///') && !md.includes('[ref]:'));
	});
	it('names the transcript range in its heading', () => {
		const m = model();
		m.range = { fromMs: 60000, toMs: null };
		assert.ok(pack.buildPackMarkdown(m).includes('## Transcript (01:00 to end)'));
	});
});

describe('html builder', () => {
	const model = () => ({
		title: '<script>alert("t")</script>', recordedAt: '2026-12-07T10:00:00Z', durationMs: 60000, createdAt: '2026-12-08T00:00:00.000Z',
		summary: '## <img src=x onerror=1>\n- **bold** & [l](javascript:alert(1))\n`<code>`', notes: '<b>n</b>',
		transcript: [{ elapsed: '00:01', author: '"><script>x</script>', text: HOSTILE }], range: null,
		images: [{ file: 'manual-0001.png', elapsed: '00:05', caption: '"><img src=x onerror=alert(1)>' }, { file: '../evil.png', elapsed: '00:06', caption: '' }],
	});
	const html = pack.buildPackHtml(model(), (f) => `file:///rec/${f}`);

	it('escapes everything untrusted', () => {
		assert.ok(!/<script/i.test(html.replace(/<meta[^>]*>/, '')));
		assert.ok(!html.includes('<img src=x'));
		assert.ok(!html.includes('<b>n</b>'));
		assert.ok(html.includes('&lt;script&gt;alert(&quot;t&quot;)&lt;/script&gt;'));
		assert.ok(html.includes('<strong>bold</strong> &amp;'));
		assert.ok(!html.includes('<a '));
	});
	it('has a CSP with no script and no network, and only file: images', () => {
		assert.match(html, /Content-Security-Policy" content="default-src 'none'; img-src file:; style-src 'unsafe-inline'"/);
		assert.ok(!/script-src/.test(html));
		const srcs = [...html.matchAll(/<img src="([^"]*)"/g)].map((m) => m[1]);
		assert.deepStrictEqual(srcs, ['file:///rec/manual-0001.png']);
	});
	it('quotes the image URL and skips a name that fails the pattern', () => {
		const h = pack.buildPackHtml({ ...model(), images: [{ file: 'manual-0001.png', elapsed: '', caption: '' }] }, () => 'file:///a" onerror="x');
		assert.ok(h.includes('src="file:///a&quot; onerror=&quot;x"'));
		assert.ok(!html.includes('evil.png'));
	});
	it('escapeHtml covers the five characters', () => {
		assert.strictEqual(pack.escapeHtml(`<>&"'`), '&lt;&gt;&amp;&quot;&#39;');
	});
});

describe('email draft', () => {
	it('puts the title in the subject, the summary in the body and leaves the recipient empty', () => {
		const { url, truncated } = pack.buildMailto({ title: 'Weekly sync', summary: SUMMARY, folderName: '2026-12-07 Weekly sync' });
		assert.ok(url.startsWith('mailto:?subject=Weekly%20sync&body='));
		const body = decodeURIComponent(url.split('&body=')[1]);
		assert.ok(body.includes('Ann: send the deck (due: Friday)'));
		assert.ok(!body.includes('##') && body.includes('Action Items'));
		assert.ok(body.includes('"2026-12-07 Weekly sync"'));
		assert.ok(body.includes('\r\n'));
		assert.strictEqual(truncated, false);
	});
	it('caps a long summary at about 1500 characters and says where the full pack is, by name', () => {
		const { url, truncated } = pack.buildMailto({ title: 't', summary: 'word '.repeat(2000), folderName: 'my folder' });
		const body = decodeURIComponent(url.split('&body=')[1]);
		assert.ok(truncated);
		assert.ok(body.length < pack.MAILTO_BODY_MAX + 200, String(body.length));
		assert.ok(body.includes('[Shortened.]') && body.includes('"my folder"'));
		assert.ok(!body.includes('/'));
	});
	it('encodes hostile titles and keeps line breaks out of the subject', () => {
		const { url } = pack.buildMailto({ title: 'a&body=x\r\nBcc: z@z.z #?%', summary: 's', folderName: 'f' });
		assert.strictEqual(url.split('&body=').length, 2);
		assert.ok(!/[\r\n ]/.test(url));
		assert.strictEqual(decodeURIComponent(url.slice(url.indexOf('subject=') + 8, url.indexOf('&body='))), 'a&body=x Bcc: z@z.z #?%');
	});
	it('falls back to a generic subject and caps a long one', () => {
		assert.ok(pack.buildMailto({ title: '', summary: 's', folderName: 'f' }).url.includes('subject=Meeting%20recording'));
		const subject = decodeURIComponent(pack.buildMailto({ title: 'x'.repeat(500), summary: 's', folderName: 'f' }).url.split('subject=')[1].split('&')[0]);
		assert.strictEqual(subject.length, 200);
	});
	it('only a mailto: URL passes the scheme check', () => {
		assert.ok(pack.isMailtoUrl('mailto:?subject=a'));
		assert.ok(pack.isMailtoUrl('MAILTO:x@y.z'));
		for (const bad of ['http://x', 'https://x', 'javascript:alert(1)', 'file:///etc/passwd', ' mailto:x', 'xmailto:x', 'data:text/html,1', '', null, 5, 'mailto:' + 'a'.repeat(9000)]) assert.ok(!pack.isMailtoUrl(bad), String(bad));
		assert.ok(pack.isMailtoUrl(pack.buildMailto({ title: 't', summary: 's', folderName: 'f' }).url));
	});
});

describe('AppBus event', () => {
	it('recorder.pack.ready carries title, folder name and hasPdf, never a path', () => {
		const e = busEvents.packReady({ title: 'Weekly', folder: '/home/u/Recordings/2026-12-07 Weekly', hasPdf: true });
		assert.deepStrictEqual(e, { type: 'recorder.pack.ready', data: { title: 'Weekly', folder: '2026-12-07 Weekly', hasPdf: true } });
		assert.strictEqual(busEvents.packReady({ title: 'x', folder: 'f', hasPdf: 'yes' }).data.hasPdf, false);
		assert.strictEqual(busEvents.packReady({ title: 'x'.repeat(500), folder: 'f' }).data.title.length, 200);
	});
	it('is in the spec doc list', () => {
		assert.ok(fs.readFileSync(path.join(__dirname, '../../docs-site/docs/development/appbus-spec.md'), 'utf8').includes('`recorder.pack.ready`'));
	});
});

describe('createPack', () => {
	let dir;
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recorder-pack-'));
		fs.mkdirSync(path.join(dir, '2026-12-07 Weekly'));
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	const make = (extra = {}) => {
		const folder = path.join(dir, '2026-12-07 Weekly');
		fs.writeFileSync(path.join(folder, 'meta.json'), JSON.stringify(meta()));
		fs.writeFileSync(path.join(folder, 'summary.md'), SUMMARY);
		fs.writeFileSync(path.join(folder, 'manual-0001.png'), 'png');
		fs.writeFileSync(path.join(folder, 'screenshot-0001.jpg'), 'jpg');
		return { folder, ...extra };
	};

	it('writes pack.md and only the chosen images, publishes the event, and renders the PDF from a local file', async () => {
		const { folder } = make();
		const events = [];
		let html = '';
		const res = await pack.createPack({
			folder,
			options: opts({ images: ['manual-0001.png'] }),
			publish: (e) => events.push(e),
			pdf: async (file) => {
				html = fs.readFileSync(file, 'utf8');
				return Buffer.from('%PDF-fake');
			},
		});
		assert.ok(res.ok, res.error);
		const packDir = path.join(folder, '2026-12-07 Weekly - pack');
		assert.deepStrictEqual(fs.readdirSync(packDir).sort(), ['2026-12-07 Weekly.pdf', 'images', 'pack.md']);
		assert.deepStrictEqual(fs.readdirSync(path.join(packDir, 'images')), ['manual-0001.png']);
		assert.ok(html.includes('file://') && html.includes('manual-0001.png'));
		assert.deepStrictEqual(events, [{ type: 'recorder.pack.ready', data: { title: 'Weekly <b>sync</b>', folder: '2026-12-07 Weekly', hasPdf: true } }]);
	});

	it('markdown only makes no PDF, pdf only makes no pack.md, and a re-run replaces the old pack', async () => {
		const { folder } = make();
		const packDir = path.join(folder, '2026-12-07 Weekly - pack');
		const pdf = async () => Buffer.from('%PDF');
		const events = [];
		await pack.createPack({ folder, options: opts({ format: 'markdown' }), publish: (e) => events.push(e), pdf });
		assert.deepStrictEqual(fs.readdirSync(packDir), ['pack.md']);
		assert.strictEqual(events[0].data.hasPdf, false);
		await pack.createPack({ folder, options: opts({ format: 'pdf' }), publish: (e) => events.push(e), pdf });
		assert.deepStrictEqual(fs.readdirSync(packDir), ['2026-12-07 Weekly.pdf']);
		assert.strictEqual(events[1].data.hasPdf, true);
	});

	it('reports an empty pack and a PDF failure without publishing', async () => {
		const { folder } = make();
		const events = [];
		const none = await pack.createPack({ folder, options: opts({ summary: false, notes: false, transcript: false }), publish: (e) => events.push(e), pdf: async () => Buffer.alloc(0) });
		assert.strictEqual(none.ok, false);
		const boom = await pack.createPack({ folder, options: opts(), publish: (e) => events.push(e), pdf: async () => { throw new Error('/secret/path'); } });
		assert.deepStrictEqual(boom, { ok: false, error: 'The pack could not be created.' });
		assert.deepStrictEqual(events, []);
	});

	it('the default reader refuses an image that is a symlink out of the folder', () => {
		const { folder } = make();
		const outside = path.join(dir, 'outside.png');
		fs.writeFileSync(outside, 'x');
		fs.symlinkSync(outside, path.join(folder, 'manual-0002.png'));
		const reader = pack.folderIo(folder);
		assert.ok(reader.imagePath('manual-0001.png'));
		assert.strictEqual(reader.imagePath('manual-0002.png'), null);
		assert.strictEqual(reader.imagePath('../outside.png'), null);
		assert.strictEqual(reader.imagePath('manual-0009.png'), null);
	});
});

describe('config', () => {
	it('recorder.pack.defaultFormat defaults to both', () => {
		const text = fs.readFileSync(path.join(__dirname, '../../app/plugins/recorder/configFragment.js'), 'utf8');
		assert.ok(/"pack": \{\s*"defaultFormat": "both"/.test(text));
		assert.ok(fragment);
	});
});

describe('review fixes: mailto length, link filtering, symlinked files', () => {
	const { buildMailto, isMailtoUrl, folderIo } = require('../../app/plugins/recorder/meetingPack');
	it('a long non-Latin summary still gives a mailto link the email button accepts', () => {
		const { url, truncated } = buildMailto({ title: '会議', summary: '決定事項。'.repeat(600), folderName: 'rec' });
		assert.strictEqual(isMailtoUrl(url), true);
		assert.ok(url.length <= 8000);
		assert.strictEqual(truncated, true);
	});
	it('a symlinked summary.md is not read into a pack, and a regular one is', () => {
		const fs = require('node:fs');
		const os = require('node:os');
		const path = require('node:path');
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packlink-'));
		fs.writeFileSync(path.join(dir, 'secret.txt'), 'top secret');
		fs.symlinkSync(path.join(dir, 'secret.txt'), path.join(dir, 'summary.md'));
		fs.writeFileSync(path.join(dir, 'notes.md'), 'fine');
		const io = folderIo(dir);
		assert.strictEqual(io.read('summary.md'), null);
		assert.strictEqual(io.read('notes.md'), 'fine');
		fs.rmSync(dir, { recursive: true, force: true });
	});
});
